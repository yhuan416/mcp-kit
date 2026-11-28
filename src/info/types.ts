export interface InfoEndpointSpec {
  path?: string;
  auth?: string;
  desc?: string;
}

export interface InfoSnippet {
  title: string;
  code: string;
}

export interface InfoIntegration {
  hint?: string;
  snippets?: InfoSnippet[];
}

export type InfoSection = Record<string, unknown>;

export interface ServiceInfo {
  contract: string;
  service: string;
  version: string;
  summary?: string;
  build?: string;
  git?: string;
  deployment?: InfoSection;
  storage?: InfoSection;
  limits?: InfoSection;
  endpoints?: Record<string, string | InfoEndpointSpec>;
  integration?: InfoIntegration;
  changelog?: string;
  changelog_path?: string;
  labels?: Record<string, string>;
  [key: string]: unknown;
}

export interface BuildServiceInfoOptions {
  service: string;
  version: string;
  summary?: string;
  build?: string;
  git?: string;
  deployment?: InfoSection | (() => InfoSection);
  storage?: InfoSection | (() => InfoSection);
  limits?: InfoSection | (() => InfoSection);
  endpoints?:
    Record<string, string | InfoEndpointSpec> | (() => Record<string, string | InfoEndpointSpec>);
  integration?: InfoIntegration | (() => InfoIntegration);
  labels?: Record<string, string>;
  changelogPath?: string;
  changelogLines?: number;
  extra?: Record<string, unknown>;
  /** Recompute dynamic sections on every call. Result is merged last. */
  dynamic?: () => Record<string, unknown>;
}

export interface DirStats {
  path: string;
  entries: number;
  files: number;
  sizeBytes: number;
  truncated: boolean;
}

export type HeaderSource =
  { headers: Headers } | { headers: Record<string, string | string[] | undefined> };

export interface ResolvePublicUrlOptions {
  publicUrl?: string;
  envUrl?: string;
  req?: HeaderSource;
  fallback?: string;
}

export interface InfoEndpoint {
  contract: string;
  version: string;
  build(): ServiceInfo;
  handle(req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse): void;
}
