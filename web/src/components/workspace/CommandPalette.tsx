"use client";

import { FolderPlus, MessageSquarePlus, Moon, Settings, Sun, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { FileIcon, mimeToFileType } from "@/components/ui/FileIcon";
import { flattenFolderTree } from "./folderHelpers";
import { useWorkspace } from "./WorkspaceProvider";

export function CommandPalette() {
  const router = useRouter();
  const { resolvedTheme, setTheme } = useTheme();
  const {
    tree,
    allDocuments,
    commandOpen,
    setCommandOpen,
    setActiveDialog,
    startChat,
  } = useWorkspace();

  const folders = tree ? flattenFolderTree(tree.folders) : [];
  const conversations = tree?.conversations ?? [];

  const go = (href: string) => {
    setCommandOpen(false);
    router.push(href);
  };

  return (
    <CommandDialog
      open={commandOpen}
      onOpenChange={setCommandOpen}
      title="Search workspace"
      description="Jump to folders, documents, chats, or actions."
    >
      <CommandInput placeholder="Search documents, folders, chats, or actions…" />
      <CommandList>
        <CommandEmpty>No matching items.</CommandEmpty>

        <CommandGroup heading="Actions">
          <CommandItem
            onSelect={() => {
              setCommandOpen(false);
              setActiveDialog({ type: "upload", folderId: null });
            }}
          >
            <Upload className="size-4" />
            <span>Upload document</span>
          </CommandItem>
          <CommandItem
            onSelect={() => {
              setCommandOpen(false);
              setActiveDialog({ type: "new-folder", parentId: null });
            }}
          >
            <FolderPlus className="size-4" />
            <span>New folder</span>
          </CommandItem>
          <CommandItem
            onSelect={() => {
              setCommandOpen(false);
              void startChat({});
            }}
          >
            <MessageSquarePlus className="size-4" />
            <span>New chat</span>
          </CommandItem>
          <CommandItem
            onSelect={() => {
              setTheme(resolvedTheme === "dark" ? "light" : "dark");
              setCommandOpen(false);
            }}
          >
            {resolvedTheme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
            <span>Toggle light / dark theme</span>
          </CommandItem>
          <CommandItem onSelect={() => go("/settings")}>
            <Settings className="size-4" />
            <span>Settings</span>
          </CommandItem>
        </CommandGroup>

        {folders.length > 0 ? (
          <>
            <CommandSeparator />
            <CommandGroup heading="Folders">
              {folders.map((folder) => (
                <CommandItem key={folder.id} onSelect={() => go(`/folders/${folder.id}`)}>
                  <FileIcon type="folder" size="sm" />
                  <span className="truncate">{folder.name}</span>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {folder.documentCount}
                  </span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        ) : null}

        {allDocuments.length > 0 ? (
          <>
            <CommandSeparator />
            <CommandGroup heading="Documents">
              {allDocuments.map((doc) => {
                const version = doc.currentVersion ?? doc.latestVersion;
                return (
                  <CommandItem key={doc.id} onSelect={() => go(`/documents/${doc.id}`)}>
                    <FileIcon type={mimeToFileType(version?.mimeType)} size="sm" />
                    <span className="truncate">{doc.title}</span>
                  </CommandItem>
                );
              })}
            </CommandGroup>
          </>
        ) : null}

        {conversations.length > 0 ? (
          <>
            <CommandSeparator />
            <CommandGroup heading="Chats">
              {conversations.slice(0, 12).map((conv) => (
                <CommandItem key={conv.id} onSelect={() => go(`/chat/${conv.id}`)}>
                  <FileIcon type="chat" size="sm" />
                  <span className="truncate">{conv.title ?? "Untitled chat"}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </>
        ) : null}
      </CommandList>
    </CommandDialog>
  );
}
