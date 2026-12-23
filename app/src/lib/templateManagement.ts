import { api } from "./api";

export type Definition = {
  header?: string | null;
  footer?: string | null;
  variables?: import("./templateVariables").Variable[];
  name: string;
  language: string;
  category: string;
  body: string;
  samples: string[];
};
export type Item = Omit<Definition, "samples"> & {
  id: string;
  revision: number;
  workflow: string;
  metaStatus?: string;
  effectiveCategory?: string;
  rejection?: string;
  lastSyncedAt?: string;
  samples?: string[];
  submissions?: { id: string; state: string; errorCode?: string; createdAt: string }[];
};
export type Catalog = {
  items: Item[];
  total: number;
  statuses: string[];
  languages: Record<string, string>;
  draftOnly: Record<string, string | undefined>;
  locales: string[];
  categories: string[];
  rights: { owner: boolean; edit: boolean; submit: boolean; sync: boolean };
  unavailable: boolean;
  lastSync?: string;
};
export type Detail = {
  item: Item;
  page?: number;
  more?: boolean;
  events: { id: string; status: string; createdAt: string; reason?: string }[];
};
export type Admin = { id: string; name: string; grant: null | { canEdit: boolean; canSubmit: boolean } };
export type Activity = {
  id: string;
  actorId: string | null;
  action: string;
  entityId: string;
  createdAt: string;
};

export function templates<T>(path: string, body?: unknown, method?: string) {
  return api<T>("/template-management" + path, { body, method });
}
export const formatDate = (value?: string) => (value ? new Date(value).toLocaleString() : "Not yet synced");
