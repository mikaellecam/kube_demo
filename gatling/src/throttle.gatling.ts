import { constantUsersPerSec, getParameter, global, scenario, simulation } from "@gatling.io/core";
import { http, status } from "@gatling.io/http";

// Steady traffic from ONE client IP (random per run, so a block never carries
// over to the next run). The API allows THROTTLE_IP_BURST (10) per 10 s per IP,
// so the OK rate in the report is the effective limit:
//   ~1 OK/s  with 1 replica, or N replicas sharing Redis
//   ~N OK/s  with N replicas and no Redis (each counts on its own)
// 429s show up as KO. Each virtual user opens its own connection, so the
// NodePort spreads requests across replicas.
//
// Pass `counters=N` = how many independent counters the setup should have
// (replicas without Redis, 1 with Redis); the run FAILS if the OK count does
// not match, i.e. if the limit is not shared the way the setup claims.
export default simulation((setUp) => {
  const rate = parseFloat(getParameter("rate", "10")); // requests per second
  const duration = parseInt(getParameter("duration", "60")); // seconds

  const protocol = http
    .baseUrl(getParameter("baseUrl", "http://127.0.0.1:8001"))
    .header("X-Forwarded-For", getParameter("ip", `203.0.113.${Math.floor(Math.random() * 254) + 1}`));

  const health = scenario("one client IP").exec(
    http("GET /api/health").get("/api/health").check(status().is(200)),
  );

  const counters = parseInt(getParameter("counters", "1"));
  const limit = parseInt(getParameter("limit", "10")); // THROTTLE_IP_BURST, per 10 s window
  // ~limit OKs per counter per 10 s window. ±50%: a window only reopens 10 s
  // after its block started, so cycles run long (measured over 30 s at 10 req/s:
  // 20 OKs for 1 counter, 85-89 for 3). Still tells 1 counter from 3 apart,
  // which is the point.
  const expected = counters * limit * Math.ceil(duration / 10);

  setUp(health.injectOpen(constantUsersPerSec(rate).during(duration)))
    .protocols(protocol)
    .assertions(global().successfulRequests().count().around(expected, expected * 0.5));
});
