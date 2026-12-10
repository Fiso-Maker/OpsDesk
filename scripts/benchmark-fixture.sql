-- The caller supplies a fresh v1 database with only the three demo requests.
INSERT INTO app_users(username, display_name, role, password_salt, password_hash)
SELECT 'bench_' || n, '합성 담당자 ' || n, 'APPROVER', u.password_salt, u.password_hash
  FROM generate_series(1, 32) n CROSS JOIN app_users u WHERE u.username = 'approver';

WITH fixtures AS (
  SELECT n, timestamptz '2026-08-01 00:00:00+09' + (n-1) * interval '44 seconds' AS t,
         CASE WHEN ((n-1) / 32) % 5 = 0 THEN 'REJECTED' ELSE 'APPROVED' END AS status,
         1 + (n-1) % 32 AS staff
    FROM generate_series(1, 180000) n
)
INSERT INTO requests(requester_id, title, description, status, created_at, decider_id, decided_at, reason)
SELECT u.id, '합성 요청 ' || n, '감사 로그 검색 측정용', f.status, f.t,
       a.id, f.t + interval '15 seconds', '합성 결정'
  FROM fixtures f
  JOIN app_users a ON a.username = 'bench_' || f.staff
  CROSS JOIN app_users u WHERE u.username = 'requester'
 ORDER BY n;

-- Allocate audit IDs in chronological order, interleaving creation and decision.
INSERT INTO audit_logs(request_id, actor_id, action, created_at)
SELECT r.id, event.actor, event.action, event.t
  FROM requests r
 CROSS JOIN LATERAL (VALUES (r.requester_id, 'CREATED', r.created_at),
                            (r.decider_id, r.status, r.decided_at)) event(actor, action, t)
 WHERE r.decider_id IS NOT NULL ORDER BY event.t;
