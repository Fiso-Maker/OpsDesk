export type Role = "REQUESTER" | "APPROVER" | "AUDITOR";
export type Status = "PENDING" | "APPROVED" | "REJECTED";
export type Decision = Exclude<Status, "PENDING">;
export type User = { id: string; username: string; role: Role; displayName: string };
export type WorkRequest = {
  id: string;
  title: string;
  description: string;
  status: Status;
  requesterId: string;
  requesterName: string;
  createdAt: string;
  decidedAt: string | null;
  deciderName: string | null;
  reason: string | null;
};
export type AuditEvent = {
  id: string; requestId: string; action: "CREATED" | Decision; actorName: string; createdAt: string;
};
export type Page<T> = { items: T[]; nextCursor: string | null };

export class ApiError extends Error {
  constructor(public readonly status: number, message: string) { super(message); }
}

export async function api<T>(path: string, body?: object, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch("/api" + path, {
      method: body === undefined ? "GET" : "POST",
      credentials: "same-origin", cache: "no-store", signal,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(0, "서버에 연결할 수 없습니다. 연결을 확인한 뒤 다시 시도하세요.");
  }
  if (response.status === 401 && !signal?.aborted && !["/auth/login", "/auth/me"].includes(path)) {
    window.dispatchEvent(new Event("opsdesk-session-ended"));
  }
  if (!response.ok) {
    const messages: Record<number, string> = {
      400: "입력 내용의 형식과 길이를 확인하세요.",
      401: "계정 정보를 확인하세요.",
      403: "현재 계정에는 이 작업을 수행할 권한이 없습니다.",
      404: "해당 요청을 찾을 수 없습니다.",
      409: "다른 담당자가 먼저 처리했습니다. 최신 처리 결과를 확인하세요.",
    };
    throw new ApiError(response.status, messages[response.status] ?? "서버에서 작업을 완료하지 못했습니다. 다시 시도하세요.");
  }
  const text = await response.text();
  return (text ? JSON.parse(text) : undefined) as T;
}

export const errorText = (error: unknown) => error instanceof Error ? error.message : "작업을 완료하지 못했습니다.";
export const roleName: Record<Role, string> = { REQUESTER: "요청자", APPROVER: "승인자", AUDITOR: "감사자" };
export const statusName: Record<Status, string> = { PENDING: "대기", APPROVED: "승인", REJECTED: "반려" };
const dateOptions: Intl.DateTimeFormatOptions = {
  year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false,
};
const formatter = new Intl.DateTimeFormat("ko-KR", dateOptions);
// Audit search uses a fixed UTC+09 day, including dates during Korea's historical DST.
const auditFormatter = new Intl.DateTimeFormat("ko-KR", { ...dateOptions, timeZone: "Etc/GMT-9" });
export const timeText = (date: string) => formatter.format(new Date(date));
export const auditTimeText = (date: string) => auditFormatter.format(new Date(date));
