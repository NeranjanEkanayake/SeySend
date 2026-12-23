export type Role = "OWNER" | "ADMIN" | "STAFF";

export interface User {
  templateManagement?: boolean;
  id: string;
  email: string;
  name: string;
  role: Role;
}

export interface WaPhoneLine {
  id: string;
  phoneNumberId: string;
  displayPhone: string;
  label: string | null;
  isActive: boolean;
}

export interface TeamUser extends User {
  isActive: boolean;
  createdAt: string;
  lastLoginAt: string | null;
  _count: { groups: number };
  waLines: WaPhoneLine[];
}

export type MessageType =
  | "TEXT"
  | "IMAGE"
  | "AUDIO"
  | "VIDEO"
  | "DOCUMENT"
  | "STICKER"
  | "LOCATION"
  | "TEMPLATE"
  | "UNSUPPORTED";

export type MessageStatus = "QUEUED" | "SENT" | "DELIVERED" | "READ" | "FAILED" | "SKIPPED" | "RECEIVED";

export interface Media {
  url: string;
  mime: string | null;
  filename: string | null;
  size?: number | null;
}

export interface Message {
  id: string;
  conversationId: string;
  direction: "INBOUND" | "OUTBOUND";
  type: MessageType;
  body: string | null;
  templateName: string | null;
  media: Media | null;
  status: MessageStatus;
  errorCode: string | null;
  errorMessage: string | null;
  sentBy: { id: string; name: string } | null;
  broadcastId: string | null;
  groupId: string | null;
  createdAt: string;
}

export interface Conversation {
  id: string;
  contact: { id: string; phone: string; name: string | null; optedOut: boolean };
  lastMessageAt: string | null;
  lastInboundAt: string | null;
  unreadCount: number;
  windowOpen: boolean;
  /** ISO expiry of the Meta 24h customer service window, or null if never opened. */
  windowExpiresAt?: string | null;
  lastMessage: Message | null;
}

/** Saved WhatsApp recipient (directory / new chat). */
export interface SavedContact {
  id: string;
  phone: string;
  name: string | null;
  optedOut: boolean;
  conversationId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GroupFolder {
  id: string;
  name: string;
  groupCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Group {
  id: string;
  name: string;
  description: string | null;
  folderId?: string | null;
  folder?: { id: string; name: string } | null;
  createdBy: { id: string; name: string } | null;
  memberCount: number;
  archivedAt?: string | null;
  /** Sum of unread inbound messages across members in this group. */
  unreadCount?: number;
  /** How many members currently have unread chats. */
  unreadMembers?: number;
  createdAt: string;
  updatedAt: string;
}

export interface GroupMember {
  contactId: string;
  phone: string;
  name: string | null;
  optedOut: boolean;
  conversationId: string | null;
  addedAt: string;
  archivedAt?: string | null;
}

export interface Broadcast {
  id: string;
  groupId: string;
  type: MessageType;
  body: string | null;
  templateName: string | null;
  media: Media | null;
  status: "QUEUED" | "PROCESSING" | "COMPLETED" | "FAILED";
  totalRecipients: number;
  sentCount: number;
  failedCount: number;
  skippedCount: number;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  completedAt: string | null;
}

export interface Template {
  header?: string;
  footer?: string;
  variables?: import("./templateVariables").Variable[];
  name: string;
  language: string;
  category: string;
  body: string;
  paramCount: number;
  hasMediaHeader: boolean;
}

export type ComposePayload =
  | { kind: "text"; body: string }
  | { kind: "media"; uploadToken: string; caption?: string }
  | { kind: "template"; name: string; language: string; params?: string[] };
