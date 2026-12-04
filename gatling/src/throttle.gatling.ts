import { constantUsersPerSec, getParameter, scenario, simulation } from "@gatling.io/core";
import { http, status } from "@gatling.io/http";

// Steady traffic from ONE client IP. The API allows THROTTLE_IP_BURST (10) per
// 10 s per IP, so the OK rate in the report is the effective limit:
//   ~1 OK/s  with 1 replica, or N replicas sharing Redis
//   ~N OK/s  with N replicas and no Redis (each counts on its own)
// 429s show up as KO. Each virtual user opens its own connection, so the
// NodePort spreads requests across replicas.
export default simulation((setUp) => {
  const rate = parseFloat(getParameter("rate", "10")); // requests per second
  const duration = parseInt(getParameter("duration", "60")); // seconds

  const protocol = http
    .baseUrl(getParameter("baseUrl", "http://127.0.0.1:8001"))
    .header("X-Forwarded-For", getParameter("ip", "203.0.113.7"));

  const health = scenario("one client IP").exec(
    http("GET /api/health").get("/api/health").check(status().is(200)),
  );

  setUp(health.injectOpen(constantUsersPerSec(rate).during(duration))).protocols(protocol);
});
