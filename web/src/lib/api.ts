import type { ApiErrorBody } from "./types";

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

interface RequestOptions {
  redirectOn401?: boolean;
}

function parseErrorBody(raw: unknown): ApiErrorBody["error"] {
  if (
    typeof raw === "object" &&
    raw !== null &&
    "error" in raw &&
    typeof (raw as { error?: unknown }).error === "object" &&
    (raw as { error?: unknown }).error !== null
  ) {
    const err = (raw as { error: { code?: unknown; message?: unknown } }).error;
    return {
      code: typeof err.code === "string" ? err.code : "REQUEST_FAILED",
      message: typeof err.message === "string" ? err.message : "Request failed.",
    };
  }
  return { code: "REQUEST_FAILED", message: "Request failed." };
}

export async function apiRequest<T>(
  path: string,
  init: RequestInit = {},
  options: RequestOptions = {},
): Promise<T> {
  const { redirectOn401 = true } = options;
  const headers = new Headers(init.headers);
  if (init.body !== undefined && !(init.body instanceof FormData) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }

  const res = await fetch(`/api${path}`, {
    ...init,
    headers,
    credentials: "include",
  });

  if (res.status === 401 && redirectOn401 && typeof window !== "undefined") {
    const pathname = window.location.pathname;
    if (pathname !== "/login" && pathname !== "/signup") {
      window.location.assign("/login");
    }
  }

  if (!res.ok) {
    let parsed: unknown = null;
    try {
      parsed = await res.json();
    } catch {
      parsed = null;
    }
    const err = parseErrorBody(parsed);
    throw new ApiError(res.status, err.code, err.message);
  }

  if (res.status === 204) {
    return undefined as T;
  }

  return (await res.json()) as T;
}

export function apiGet<T>(path: string, options?: RequestOptions): Promise<T> {
  return apiRequest<T>(path, { method: "GET" }, options);
}

export function apiPost<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
  return apiRequest<T>(
    path,
    {
      method: "POST",
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    options,
  );
}

export function apiDelete<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
  return apiRequest<T>(
    path,
    {
      method: "DELETE",
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    options,
  );
}

export function apiPatch<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
  return apiRequest<T>(
    path,
    {
      method: "PATCH",
      body: body === undefined ? undefined : JSON.stringify(body),
    },
    options,
  );
}

export function apiUpload<T>(
  path: string,
  file: File,
  options?: RequestOptions & { fields?: Record<string, string | null | undefined> },
): Promise<T> {
  const formData = new FormData();
  if (options?.fields) {
    for (const [key, value] of Object.entries(options.fields)) {
      if (value !== undefined && value !== null) {
        formData.append(key, value);
      }
    }
  }
  formData.append("file", file);
  return apiRequest<T>(
    path,
    {
      method: "POST",
      body: formData,
    },
    options,
  );
}
