import React, { FormEvent, useEffect, useState } from "react";
import { api, AuditEvent, auditTimeText, Decision, errorText, User } from "./api";
import { Feedback, Pagination, usePage } from "./common";

type AuditFilters = { actorId: string; result: Decision | ""; from: string; to: string };
type Actor = Pick<User, "id" | "displayName">;
const emptyFilters: AuditFilters = { actorId: "", result: "", from: "", to: "" };
const actionName: Record<AuditEvent["action"], string> = { CREATED: "요청 등록", APPROVED: "승인", REJECTED: "반려" };

export default function Audit() {
  const [draft, setDraft] = useState(emptyFilters);
  const [applied, setApplied] = useState(emptyFilters);
  const [history, setHistory] = useState<(string | null)[]>([null]);
  const [revision, setRevision] = useState(0);
  const [actors, setActors] = useState<Actor[]>([]);
  const [actorError, setActorError] = useState("");
  const [actorRevision, setActorRevision] = useState(0);
  const { result, error } = usePage<AuditEvent>("/audit", history[history.length - 1], revision, applied);
  const invalidRange = !!(draft.from && draft.to && draft.from > draft.to);

  useEffect(() => {
    const controller = new AbortController();
    setActorError("");
    api<{ items: Actor[] }>("/audit/actors", undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setActors(data.items);
    }).catch(err => {
      if (!controller.signal.aborted) setActorError(errorText(err));
    });
    return () => controller.abort();
  }, [actorRevision]);

  function apply(filters: AuditFilters) {
    setApplied(filters);
    setHistory([null]);
    setRevision(value => value + 1);
  }
  function search(event: FormEvent) {
    event.preventDefault();
    if (!invalidRange) apply(draft);
  }
  function reset() {
    setDraft(emptyFilters);
    apply(emptyFilters);
  }

  return <>
    <header className="page-head"><div><h1>감사 로그</h1>
      <p>요청 등록과 처리 이력을 최신순으로 확인하세요. 조회 기간과 일시는 한국 표준시(UTC+09:00) 기준입니다.</p></div></header>
    <section className="card list-card" aria-label="감사 로그 검색 및 결과">
      <div className="card-head"><h2>활동 기록</h2>
        <button className="text-button" onClick={() => setRevision(value => value + 1)}>↻ 새로고침</button></div>
      <form className="audit-search" aria-label="감사 로그 검색" onSubmit={search}>
        <div className="audit-fields">
          <div className="audit-field"><label htmlFor="audit-actor">담당자</label>
            <select id="audit-actor" name="actorId" value={draft.actorId} onChange={e => setDraft({ ...draft, actorId: e.target.value })}>
            <option value="">전체 담당자</option>
            {actors.map(actor => <option key={actor.id} value={actor.id}>{actor.displayName} (#{actor.id})</option>)}
            </select></div>
          <div className="audit-field"><label htmlFor="audit-result">승인 결과</label>
            <select id="audit-result" name="result" value={draft.result} onChange={e => setDraft({ ...draft, result: e.target.value as AuditFilters["result"] })}>
            <option value="">전체 (요청 등록 포함)</option><option value="APPROVED">승인</option><option value="REJECTED">반려</option>
            </select></div>
          <label className="audit-field">시작일<input type="date" name="from" value={draft.from} max="9999-12-31"
            onChange={e => setDraft({ ...draft, from: e.target.value })} /></label>
          <label className="audit-field">종료일<input type="date" name="to" value={draft.to} max="9999-12-31" aria-invalid={invalidRange}
            aria-describedby={invalidRange ? "audit-range-error" : undefined} onChange={e => setDraft({ ...draft, to: e.target.value })} /></label>
        </div>
        {invalidRange && <p role="alert" id="audit-range-error" className="feedback error">종료일은 시작일과 같거나 그 이후여야 합니다.</p>}
        {actorError && <Feedback error>담당자 목록을 불러오지 못했습니다. {actorError} <button type="button"
          onClick={() => setActorRevision(value => value + 1)}>다시 시도</button></Feedback>}
        <div className="actions"><button type="button" onClick={reset}>초기화</button>
          <button className="primary" disabled={invalidRange}>검색</button></div>
      </form>
      <div className="table-scroll"><table className="audit-table"><thead>
        <tr><th>일시</th><th>요청 번호</th><th>작업</th><th>담당자</th></tr></thead><tbody>
        {result?.items.map(row => <tr key={row.id}><td>{auditTimeText(row.createdAt)}</td>
          <td className="mono">REQ-{row.requestId}</td><td>{actionName[row.action]}</td><td>{row.actorName}</td></tr>)}
      </tbody></table></div>
      {error && <Feedback error>{error}</Feedback>}
      {!error && !result && <p className="empty" role="status">기록을 불러오는 중…</p>}
      {result?.items.length === 0 && <p className="empty" role="status">검색 조건에 해당하는 기록이 없습니다.</p>}
      <Pagination index={history.length - 1} hasNext={!!result?.nextCursor}
        previous={() => setHistory(history.slice(0, -1))}
        next={() => { if (result?.nextCursor) setHistory([...history, result.nextCursor]); }} />
    </section>
  </>;
}
