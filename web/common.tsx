import React, { useEffect, useState } from "react";
import { api, errorText, Page, Status, statusName } from "./api";

export function Brand() {
  return <div className="brand" aria-label="OpsDesk"><span className="brand-mark" aria-hidden="true">
    <i></i><i></i><i></i>
  </span>OpsDesk</div>;
}

export function Badge({ status }: { status: Status }) {
  return <span className={"badge " + status.toLowerCase()}><i aria-hidden="true" />{statusName[status]}</span>;
}

export function Feedback({ children, error = false }: { children: React.ReactNode; error?: boolean }) {
  return <div className={"feedback" + (error ? " error" : "")} role={error ? "alert" : "status"}>{children}</div>;
}

export function usePage<T>(path: string, cursor: string | null, revision: number, filters: Record<string, string> = {}) {
  const query = new URLSearchParams({ limit: "8" });
  if (cursor !== null) query.set("cursor", cursor);
  for (const [key, value] of Object.entries(filters)) {
    if (value) query.set(key, value);
  }
  const address = path + "?" + query.toString();
  const [response, setResponse] = useState<{
    address: string; revision: number; result: Page<T> | null; error: string;
  } | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api<Page<T>>(address, undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setResponse({ address, revision, result: data, error: "" });
    }).catch(err => {
      if (!controller.signal.aborted) setResponse({ address, revision, result: null, error: errorText(err) });
    });
    return () => controller.abort();
  }, [address, revision]);
  if (response?.address === address && response.revision === revision) return response;
  return { result: null, error: "" };
}

export function Pagination({ index, hasNext, previous, next }: {
  index: number; hasNext: boolean; previous: () => void; next: () => void;
}) {
  return <nav className="pager" aria-label="페이지 이동">
    <span>{index + 1}페이지</span>
    <button type="button" disabled={index === 0} onClick={previous}>← 이전</button>
    <button type="button" disabled={!hasNext} onClick={next}>다음 →</button>
  </nav>;
}
