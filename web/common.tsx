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

export function usePage<T>(path: string, cursor: string | null, revision: number, filter = "") {
  const [result, setResult] = useState<Page<T> | null>(null);
  const [error, setError] = useState("");
  const query = new URLSearchParams({ limit: "8" });
  if (cursor !== null) query.set("cursor", cursor);
  if (filter) query.set("status", filter);
  const address = path + "?" + query.toString();
  useEffect(() => {
    const controller = new AbortController();
    setResult(null);
    setError("");
    api<Page<T>>(address, undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setResult(data);
    }).catch(err => {
      if (!controller.signal.aborted) setError(errorText(err));
    });
    return () => controller.abort();
  }, [address, revision]);
  return { result, error };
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
