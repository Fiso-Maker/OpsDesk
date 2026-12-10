import React, { FormEvent, useEffect, useRef, useState } from "react";
import { api, ApiError, Decision, errorText, Status, statusName, timeText, User, WorkRequest } from "./api";
import { Badge, Feedback, Pagination, usePage } from "./common";

function NewRequest({ created, cancel }: { created: (id: string) => void; cancel: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const title = String(data.get("title")).trim();
    const description = String(data.get("description")).trim();
    if (!title || !description) { setError("제목과 요청 내용을 입력하세요."); return; }
    setBusy(true);
    setError("");
    try {
      const result = await api<WorkRequest>("/requests", { title, description });
      created(result.id);
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }
  return <form onSubmit={submit} className="stack">
    <h2>요청 등록</h2>
    <label>제목<input autoFocus name="title" required maxLength={120} placeholder="어떤 작업이 필요한가요?" /></label>
    <label>요청 내용<textarea name="description" required maxLength={2000} rows={6} placeholder="대상, 변경 사항과 요청 사유를 작성하세요." /></label>
    {error && <Feedback error>{error}</Feedback>}
    <div className="actions"><button type="button" className="subtle" onClick={cancel} disabled={busy}>취소</button>
      <button className="primary" disabled={busy}>{busy ? "등록 중…" : "등록하기"}</button></div>
  </form>;
}

function DecisionForm({ id, changed }: { id: string; changed: (notice: string) => void }) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function decide(decision: Decision) {
    if (busy) return;
    if (decision === "REJECTED" && !reason.trim()) { setError("반려 사유를 입력하세요."); return; }
    setBusy(true);
    setError("");
    try {
      await api("/requests/" + id + "/decision", { decision, reason: reason.trim() });
      changed("요청을 " + statusName[decision] + "했습니다.");
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) changed(err.message);
      else setError(errorText(err));
    } finally { setBusy(false); }
  }
  return <div className="decision stack"><h3>검토 결과</h3>
    <label>처리 사유<textarea rows={3} maxLength={500} value={reason} onChange={e => setReason(e.target.value)}
      placeholder="반려할 때는 사유를 입력하세요." /></label>
    {error && <Feedback error>{error}</Feedback>}
    <div className="actions"><button className="reject" disabled={busy} onClick={() => decide("REJECTED")}>반려</button>
      <button className="primary" disabled={busy} onClick={() => decide("APPROVED")}>승인</button></div>
  </div>;
}

function Details({ id, user, revision, changed }: {
  id: string; user: User; revision: number; changed: (message: string) => void;
}) {
  const [record, setRecord] = useState<WorkRequest | null>(null);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setRecord(null);
    api<WorkRequest>("/requests/" + id, undefined, controller.signal)
      .then(r => { if (!controller.signal.aborted) setRecord(r); })
      .catch(err => { if (!controller.signal.aborted) setError(errorText(err)); });
    return () => controller.abort();
  }, [id, revision, retry]);
  if (error) return <Feedback error>{error} <button onClick={() => setRetry(v => v + 1)}>다시 시도</button></Feedback>;
  if (!record) return <p role="status" className="muted">상세 내용을 불러오는 중…</p>;
  const own = user.id === record.requesterId;
  return <>
    <header className="detail-head"><span className="mono">REQ-{record.id}</span><Badge status={record.status} /></header>
    <h2 className="detail-title">{record.title}</h2>
    <dl><dt>요청자</dt><dd>{record.requesterName}</dd><dt>등록 일시</dt><dd>{timeText(record.createdAt)}</dd></dl>
    <section className="description"><h3>요청 내용</h3><p>{record.description}</p></section>
    {record.status === "PENDING" && user.role === "APPROVER" &&
      (own ? <Feedback>본인이 등록한 요청은 다른 승인자가 처리해야 합니다.</Feedback> : <DecisionForm id={id} changed={changed} />)}
    {record.status !== "PENDING" && <section className="decision"><h3>처리 기록</h3>
      <dl><dt>처리자</dt><dd>{record.deciderName}</dd><dt>처리 일시</dt><dd>{record.decidedAt && timeText(record.decidedAt)}</dd>
        <dt>처리 사유</dt><dd className="wrap">{record.reason || "입력한 사유 없음"}</dd></dl></section>}
  </>;
}

export default function Requests({ user }: { user: User }) {
  const [filter, setFilter] = useState<Status | "">("");
  const [history, setHistory] = useState<(string | null)[]>([null]);
  const [selected, setSelected] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [revision, setRevision] = useState(0);
  const [notice, setNotice] = useState("");
  const panelRef = useRef<HTMLElement>(null);
  const { result, error } = usePage<WorkRequest>("/requests", history[history.length - 1], revision, { status: filter });
  function focusPanel() {
    requestAnimationFrame(() => panelRef.current?.focus());
  }
  function select(id: string) {
    setSelected(id); setWriting(false); setNotice(""); focusPanel();
  }
  function refresh(message: string) { setNotice(message); setRevision(v => v + 1); }
  function resetView() { setSelected(null); setNotice(""); setWriting(false); }
  function go(next: (string | null)[]) { setHistory(next); resetView(); }
  function newRecord(id: string) {
    setFilter(""); setHistory([null]); select(id); refresh("요청을 등록했습니다.");
  }
  const options: (Status | "")[] = ["", "PENDING", "APPROVED", "REJECTED"];
  return <>
    <header className="page-head"><div><h1>요청 관리</h1>
      <p>{user.role === "REQUESTER" ? "내가 등록한 운영 요청과 처리 결과를 확인하세요." : "운영 요청과 담당자의 처리 결과를 확인하세요."}</p></div>
      {user.role !== "AUDITOR" && <button className="primary new" onClick={() => {
        setWriting(true); setNotice(""); focusPanel();
      }}>＋ 요청 등록</button>}</header>
    <div className="columns">
      <section className="card list-card" aria-label="요청 목록"><div className="card-head"><h2>요청 목록</h2>
        <button className="text-button" onClick={() => refresh("")}>↻ 새로고침</button></div>
        <div className="filters" aria-label="처리 상태 필터">{options.map(v =>
          <button key={v || "all"} aria-pressed={v === filter} onClick={() => { setFilter(v); go([null]); }}>
            {v ? statusName[v] : "전체"}</button>)}</div>
        <div className="table-scroll"><table><thead><tr><th>요청</th><th>요청자</th><th>상태</th></tr></thead>
          <tbody>{result?.items.map(r => <tr key={r.id} className={!writing && selected === r.id ? "selected" : ""}>
            <td><button className="row-link" onClick={() => select(r.id)}><small>REQ-{r.id}</small>{r.title}</button></td>
            <td>{r.requesterName}</td><td><Badge status={r.status} /></td></tr>)}</tbody></table></div>
        {error && <Feedback error>{error}</Feedback>}
        {!error && !result && <p className="empty" role="status">요청 목록을 불러오는 중…</p>}
        {result?.items.length === 0 && <p className="empty">이 조건에 해당하는 요청이 없습니다.</p>}
        <Pagination index={history.length - 1} hasNext={!!result?.nextCursor}
          previous={() => go(history.slice(0, -1))} next={() => { if (result?.nextCursor) go([...history, result.nextCursor]); }} />
      </section>
      <section className="card detail-card" tabIndex={-1} aria-label={writing ? "요청 등록" : "요청 상세"} ref={panelRef}>
        {notice && <Feedback>{notice}</Feedback>}
        {writing ? <NewRequest created={newRecord} cancel={() => setWriting(false)} />
          : selected ? <Details key={selected} id={selected} user={user} revision={revision} changed={refresh} />
          : <div className="detail-empty"><div className="document-mark" aria-hidden="true"><i/><i/><i/></div>
            <h2>요청 상세</h2><p>목록에서 요청 제목을 선택하세요.</p></div>}
      </section>
    </div>
  </>;
}
