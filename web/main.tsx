import React, { FormEvent, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { api, ApiError, AuditEvent, errorText, roleName, timeText, User } from "./api";
import { Brand, Feedback, Pagination, usePage } from "./common";
import Requests from "./Requests";
import "./style.css";

const accounts = [
  { username: "requester", label: "요청자", scope: "요청 등록 · 내 요청 조회" },
  { username: "approver", label: "승인자 A", scope: "등록 · 검토 · 감사 로그" },
  { username: "approver2", label: "승인자 B", scope: "승인자 간 교차 검토" },
  { username: "auditor", label: "감사자", scope: "전체 요청 · 감사 로그 조회" },
];

function Login({ signedIn, notice }: { signedIn: (user: User) => void; notice: string }) {
  const [account, setAccount] = useState("requester");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setError("");
    try { signedIn(await api<User>("/auth/login", { username: account, password: "OpsDesk-demo1!" })); }
    catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }
  return <main className="login-shell">
    <div className="login-card">
      <section className="login-intro"><Brand/><div>
        <h1>운영 요청<br/>워크스페이스</h1>
        <p>운영 요청을 등록하고, 누가 어떤 결정을 내렸는지 한곳에서 확인하세요.</p>
      </div><div className="intro-flow" aria-label="업무 흐름"><span>요청 등록</span><b>→</b><span>승인·반려</span><b>→</b><span>감사 기록</span></div></section>
      <form onSubmit={submit} className="login-form">
        <h2>데모 로그인</h2><p className="muted">사용할 역할을 선택하세요. 모든 계정과 요청은 합성 데이터입니다.</p>
        {notice && <Feedback>{notice}</Feedback>}
        <fieldset disabled={busy} className="accounts"><legend className="sr-only">데모 계정</legend>
          {accounts.map(item => <label key={item.username} className={"account" + (item.username === account ? " chosen" : "")}>
            <input type="radio" name="account" checked={item.username === account} value={item.username} onChange={() => setAccount(item.username)} />
            <span><strong>{item.label}</strong><small>{item.scope}</small></span><code>{item.username}</code>
          </label>)}</fieldset>
        {error && <Feedback error>{error}</Feedback>}
        <button className="primary login-button" disabled={busy}>{busy ? "로그인 중…" : "선택한 계정으로 로그인"}</button>
      </form>
    </div>
  </main>;
}

const actionName: Record<AuditEvent["action"], string> = { CREATED: "요청 등록", APPROVED: "승인", REJECTED: "반려" };
function Audit() {
  const [history, setHistory] = useState<(string | null)[]>([null]);
  const [revision, setRevision] = useState(0);
  const { result, error } = usePage<AuditEvent>("/audit", history[history.length - 1], revision);
  return <>
    <header className="page-head"><div><h1>감사 로그</h1><p>요청 등록과 처리 이력을 최신순으로 확인하세요.</p></div></header>
    <section className="card list-card"><div className="card-head"><h2>활동 기록</h2>
      <button className="text-button" onClick={() => setRevision(v => v + 1)}>↻ 새로고침</button></div>
      <div className="table-scroll"><table className="audit-table"><thead>
        <tr><th>일시</th><th>요청 번호</th><th>작업</th><th>담당자</th></tr></thead><tbody>
        {result?.items.map(row => <tr key={row.id}><td>{timeText(row.createdAt)}</td>
          <td className="mono">REQ-{row.requestId}</td><td>{actionName[row.action]}</td><td>{row.actorName}</td></tr>)}
      </tbody></table></div>
      {error && <Feedback error>{error}</Feedback>}
      {!error && !result && <p className="empty" role="status">기록을 불러오는 중…</p>}
      {result?.items.length === 0 && <p className="empty">아직 기록된 작업이 없습니다.</p>}
      <Pagination index={history.length - 1} hasNext={!!result?.nextCursor}
        previous={() => setHistory(history.slice(0, -1))}
        next={() => { if (result?.nextCursor) setHistory([...history, result.nextCursor]); }} />
    </section>
  </>;
}

function App() {
  const [user, setUser] = useState<User | null>(null);
  const [initializing, setInitializing] = useState(true);
  const [notice, setNotice] = useState("");
  const [tab, setTab] = useState<"requests" | "audit">("requests");
  const [loggingOut, setLoggingOut] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    function ended() { setUser(null); setNotice("세션이 종료되었습니다. 다시 로그인하세요."); setTab("requests"); }
    window.addEventListener("opsdesk-session-ended", ended);
    api<User>("/auth/me", undefined, controller.signal).then(data => {
      if (!controller.signal.aborted) setUser(data);
    }).catch(err => {
      if (!controller.signal.aborted && !(err instanceof ApiError && err.status === 401)) setNotice(errorText(err));
    }).finally(() => { if (!controller.signal.aborted) setInitializing(false); });
    return () => { controller.abort(); window.removeEventListener("opsdesk-session-ended", ended); };
  }, []);
  async function logout() {
    setLoggingOut(true);
    try { await api("/auth/logout", {}); setUser(null); setNotice(""); setTab("requests"); }
    catch (err) { setError(errorText(err)); }
    finally { setLoggingOut(false); }
  }
  if (initializing) return <main className="initial" role="status">워크스페이스를 불러오는 중…</main>;
  if (!user) return <Login notice={notice} signedIn={u => { setUser(u); setError(""); setNotice(""); }} />;
  return <div className="workspace"><a className="skip" href="#content">본문으로 이동</a>
    <aside className="side"><Brand/>
      <nav aria-label="작업 메뉴">
        <button aria-current={tab === "requests" ? "page" : undefined} onClick={() => setTab("requests")}><span aria-hidden="true">▤</span>요청 관리</button>
        {user.role !== "REQUESTER" && <button aria-current={tab === "audit" ? "page" : undefined} onClick={() => setTab("audit")}><span aria-hidden="true">◷</span>감사 로그</button>}
      </nav>
      <div className="identity"><div className="avatar" aria-hidden="true">{roleName[user.role][0]}</div>
        <div><strong>{user.displayName}</strong><small>{roleName[user.role]} · {user.username}</small></div>
        <button disabled={loggingOut} onClick={logout}>로그아웃</button></div>
    </aside>
    <main id="content" tabIndex={-1} className="content">
      {error && <Feedback error>{error}</Feedback>}
      {tab === "requests" ? <Requests user={user} /> : <Audit/>}
    </main>
  </div>;
}

createRoot(document.getElementById("root")!).render(<App />);
