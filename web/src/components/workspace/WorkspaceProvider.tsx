"use client";

import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { toast } from "sonner";
import { ApiError, apiDelete, apiGet, apiPatch, apiPost, apiUpload } from "@/lib/api";
import type {
  DocumentListDto,
  UserDto,
  VersionChangeMetaDto,
  WorkspaceTreeDto,
} from "@/lib/types";
import { validateClientUploadFile } from "@/lib/uploadLimits";
import { flattenAllDocuments } from "./folderHelpers";

function versionLiveMessage(versionNumber: number, summary: VersionChangeMetaDto): string {
  if (summary.status === "PENDING") {
    return `Version ${versionNumber} is live. Comparing it with the previous version.`;
  }
  if (summary.status === "READY") {
    const count = summary.totalChanges;
    return `Version ${versionNumber} is live. ${count} ${count === 1 ? "change" : "changes"} found.`;
  }
  return `Version ${versionNumber} is live.`;
}

export interface BreadcrumbItem {
  label: string;
  href?: string;
}

export type DialogRequest =
  | { type: "new-folder"; parentId: string | null; parentName?: string }
  | { type: "rename-folder"; id: string; currentName: string }
  | { type: "move-folder"; id: string; currentName: string; currentParentId: string | null }
  | {
      type: "delete-folder";
      id: string;
      name: string;
      documentCount: number;
      subfolderCount: number;
    }
  | { type: "rename-document"; id: string; currentTitle: string }
  | { type: "move-document"; id: string; currentTitle: string; currentFolderId: string | null }
  | { type: "delete-document"; id: string; title: string; citedMessageCount: number }
  | { type: "upload"; folderId: string | null };

interface WorkspaceContextValue {
  user: UserDto | null;
  tree: WorkspaceTreeDto | null;
  allDocuments: DocumentListDto[];
  loading: boolean;
  error: string | null;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (v: boolean) => void;
  mobileSidebarOpen: boolean;
  setMobileSidebarOpen: (v: boolean) => void;
  commandOpen: boolean;
  setCommandOpen: (v: boolean) => void;
  activeDialog: DialogRequest | null;
  setActiveDialog: (dialog: DialogRequest | null) => void;
  headerBreadcrumbs: BreadcrumbItem[];
  setHeaderBreadcrumbs: (items: BreadcrumbItem[]) => void;
  headerActions: ReactNode;
  setHeaderActions: (actions: ReactNode) => void;
  refreshTree: () => Promise<void>;
  uploadDocument: (file: File, folderId?: string | null) => Promise<DocumentListDto | null>;
  createFolder: (name: string, parentId?: string | null) => Promise<void>;
  renameFolder: (id: string, name: string) => Promise<void>;
  moveFolder: (id: string, parentId: string | null) => Promise<void>;
  deleteFolder: (id: string) => Promise<void>;
  renameDocument: (id: string, title: string) => Promise<void>;
  moveDocument: (id: string, folderId: string | null) => Promise<void>;
  deleteDocument: (id: string) => Promise<void>;
  startChat: (opts: { scopeDocumentIds?: string[]; folderId?: string | null }) => Promise<void>;
  logout: () => Promise<void>;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<UserDto | null>(null);
  const [tree, setTree] = useState<WorkspaceTreeDto | null>(null);
  const [treeStale, setTreeStale] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [sidebarCollapsed, setSidebarCollapsedState] = useState(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [activeDialog, setActiveDialog] = useState<DialogRequest | null>(null);
  const [headerBreadcrumbs, setHeaderBreadcrumbs] = useState<BreadcrumbItem[]>([]);
  const [headerActions, setHeaderActions] = useState<ReactNode>(null);
  const pendingIdsRef = useRef<Set<string>>(new Set());
  const toastedVersionIdsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem("doclens-sidebar-collapsed");
      if (saved === "1") setSidebarCollapsedState(true);
    } catch {
      // Ignore storage errors
    }
  }, []);

  const setSidebarCollapsed = useCallback((v: boolean) => {
    setSidebarCollapsedState(v);
    try {
      window.localStorage.setItem("doclens-sidebar-collapsed", v ? "1" : "0");
    } catch {
      // Ignore
    }
  }, []);

  const reconcilePendingToasts = useCallback(
    (nextTree: WorkspaceTreeDto) => {
      const docs = flattenAllDocuments(nextTree.folders, nextTree.rootDocuments);
      const nextPending = new Set<string>();

      for (const doc of docs) {
        const wasPending = pendingIdsRef.current.has(doc.id);
        if (doc.pendingVersion) {
          nextPending.add(doc.id);
        } else if (wasPending) {
          const latest = doc.latestVersion;
          if (latest && !toastedVersionIdsRef.current.has(latest.id)) {
            if (latest.status === "READY") {
              toastedVersionIdsRef.current.add(latest.id);
              const summary = latest.changeSummary;
              if (latest.versionNumber >= 2 && summary) {
                if (summary.status === "READY" && summary.totalChanges === 0) {
                  toast.success(`Version ${latest.versionNumber} is live. No wording changes.`);
                } else {
                  toast.success(versionLiveMessage(latest.versionNumber, summary), {
                    action: {
                      label: "See changes",
                      onClick: () =>
                        router.push(`/documents/${doc.id}/versions/${latest.id}/changes`),
                    },
                  });
                }
              } else {
                toast.success(`"${doc.title}" is ready`, {
                  action: {
                    label: "Open",
                    onClick: () => router.push(`/documents/${doc.id}`),
                  },
                });
              }
            } else if (latest.status === "FAILED") {
              toastedVersionIdsRef.current.add(latest.id);
              toast.error(
                latest.errorMessage
                  ? `"${doc.title}" failed: ${latest.errorMessage}`
                  : `"${doc.title}" failed to process.`,
              );
            }
          }
        }
      }

      pendingIdsRef.current = nextPending;
    },
    [router],
  );

  // Never rejects: callers refresh after an action that already succeeded, so a failed refresh must
  // not be reported as a failed action. The tree is marked stale and the poll below catches up.
  const refreshTree = useCallback(async () => {
    try {
      const nextTree = await apiGet<WorkspaceTreeDto>("/workspace/tree");
      reconcilePendingToasts(nextTree);
      setTree(nextTree);
      setTreeStale(false);
    } catch {
      setTreeStale(true);
    }
  }, [reconcilePendingToasts]);

  useEffect(() => {
    let active = true;
    async function init() {
      try {
        const [me, initialTree] = await Promise.all([
          apiGet<UserDto>("/auth/me"),
          apiGet<WorkspaceTreeDto>("/workspace/tree"),
        ]);
        if (!active) return;
        setUser(me);
        const docs = flattenAllDocuments(initialTree.folders, initialTree.rootDocuments);
        pendingIdsRef.current = new Set(docs.filter((d) => d.pendingVersion).map((d) => d.id));
        setTree(initialTree);
        setError(null);
      } catch (err) {
        if (!active) return;
        if (err instanceof ApiError && err.status === 401) return;
        setError(err instanceof ApiError ? err.message : "Failed to load workspace.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void init();
    return () => {
      active = false;
    };
  }, []);

  const allDocuments = useMemo(
    () => (tree ? flattenAllDocuments(tree.folders, tree.rootDocuments) : []),
    [tree],
  );

  const shouldPoll = useMemo(
    () => treeStale || allDocuments.some((d) => d.pendingVersion !== null || Boolean(d.preparing)),
    [allDocuments, treeStale],
  );

  useEffect(() => {
    if (!shouldPoll) return;
    const timer = window.setInterval(() => {
      void refreshTree();
    }, 3000);
    return () => window.clearInterval(timer);
  }, [shouldPoll, refreshTree]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCommandOpen((open) => !open);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const uploadDocument = useCallback(
    async (file: File, folderId?: string | null): Promise<DocumentListDto | null> => {
      const validationError = validateClientUploadFile(file);
      if (validationError) {
        toast.error(validationError);
        return null;
      }
      try {
        toast.info(`Uploading "${file.name}"…`);
        const created = await apiUpload<DocumentListDto>("/documents", file, {
          fields: folderId ? { folderId } : undefined,
        });
        pendingIdsRef.current.add(created.id);
        await refreshTree();
        return created;
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : `Failed to upload "${file.name}".`);
        return null;
      }
    },
    [refreshTree],
  );

  const createFolder = useCallback(
    async (name: string, parentId?: string | null) => {
      await apiPost("/folders", { name, parentId: parentId ?? null });
      toast.success(`Folder "${name}" created`);
      await refreshTree();
    },
    [refreshTree],
  );

  const renameFolder = useCallback(
    async (id: string, name: string) => {
      await apiPatch(`/folders/${id}`, { name });
      toast.success(`Renamed folder to "${name}"`);
      await refreshTree();
    },
    [refreshTree],
  );

  const moveFolder = useCallback(
    async (id: string, parentId: string | null) => {
      await apiPatch(`/folders/${id}`, { parentId });
      toast.success("Folder moved");
      await refreshTree();
    },
    [refreshTree],
  );

  const deleteFolder = useCallback(
    async (id: string) => {
      const res = await apiDelete<{ deletedDocuments: number; deletedFolders: number }>(
        `/folders/${id}`,
      );
      toast.success(
        `Deleted folder (${res.deletedDocuments} ${res.deletedDocuments === 1 ? "doc" : "docs"})`,
      );
      await refreshTree();
    },
    [refreshTree],
  );

  const renameDocument = useCallback(
    async (id: string, title: string) => {
      await apiPatch(`/documents/${id}`, { title });
      toast.success(`Renamed to "${title}"`);
      await refreshTree();
    },
    [refreshTree],
  );

  const moveDocument = useCallback(
    async (id: string, folderId: string | null) => {
      await apiPatch(`/documents/${id}`, { folderId });
      toast.success(folderId ? "Moved document to folder" : "Moved document to unfiled");
      await refreshTree();
    },
    [refreshTree],
  );

  const deleteDocument = useCallback(
    async (id: string) => {
      await apiDelete(`/documents/${id}`);
      toast.success("Document deleted");
      await refreshTree();
    },
    [refreshTree],
  );

  const startChat = useCallback(
    async (opts: { scopeDocumentIds?: string[]; folderId?: string | null }) => {
      const created = await apiPost<{ id: string }>("/conversations", {
        scopeDocumentIds: opts.scopeDocumentIds ?? [],
        folderId: opts.folderId ?? null,
      });
      await refreshTree();
      router.push(`/chat/${created.id}`);
    },
    [refreshTree, router],
  );

  const logout = useCallback(async () => {
    await apiPost<void>("/auth/logout");
    router.push("/login");
    router.refresh();
  }, [router]);

  const value = useMemo<WorkspaceContextValue>(
    () => ({
      user,
      tree,
      allDocuments,
      loading,
      error,
      sidebarCollapsed,
      setSidebarCollapsed,
      mobileSidebarOpen,
      setMobileSidebarOpen,
      commandOpen,
      setCommandOpen,
      activeDialog,
      setActiveDialog,
      headerBreadcrumbs,
      setHeaderBreadcrumbs,
      headerActions,
      setHeaderActions,
      refreshTree,
      uploadDocument,
      createFolder,
      renameFolder,
      moveFolder,
      deleteFolder,
      renameDocument,
      moveDocument,
      deleteDocument,
      startChat,
      logout,
    }),
    [
      user,
      tree,
      allDocuments,
      loading,
      error,
      sidebarCollapsed,
      setSidebarCollapsed,
      mobileSidebarOpen,
      commandOpen,
      activeDialog,
      headerBreadcrumbs,
      headerActions,
      refreshTree,
      uploadDocument,
      createFolder,
      renameFolder,
      moveFolder,
      deleteFolder,
      renameDocument,
      moveDocument,
      deleteDocument,
      startChat,
      logout,
    ],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace() {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) {
    throw new Error("useWorkspace must be used inside WorkspaceProvider");
  }
  return ctx;
}

export function usePageHeader(breadcrumbs: BreadcrumbItem[], actions?: ReactNode) {
  const { setHeaderBreadcrumbs, setHeaderActions } = useWorkspace();
  const key = JSON.stringify(breadcrumbs);

  useEffect(() => {
    setHeaderBreadcrumbs(breadcrumbs);
    return () => setHeaderBreadcrumbs([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, setHeaderBreadcrumbs]);

  useEffect(() => {
    setHeaderActions(actions ?? null);
    return () => setHeaderActions(null);
  }, [actions, setHeaderActions]);
}
