import {
  arrayFeeder,
  constantUsersPerSec,
  getParameter,
  global,
  rampUsersPerSec,
  scenario,
  simulation,
} from "@gatling.io/core";
import { http, status } from "@gatling.io/http";

// Anonymous visitors browsing every route that answers without a login
// (Authentik is not part of the demo). Each visitor gets its own client IP, so
// the per-IP limit stays out of the way and this measures the API itself.
// The demo DB is empty: the list endpoints return [] but still query Postgres.
export default simulation((setUp) => {
  const rate = parseFloat(getParameter("rate", "20")); // new visitors per second at peak
  const duration = parseInt(getParameter("duration", "60")); // seconds at peak

  const ips = arrayFeeder(
    Array.from({ length: 50_000 }, (_, i) => ({ ip: `10.${(i >> 16) & 255}.${(i >> 8) & 255}.${i & 255}` })),
  ).random();

  const protocol = http
    .baseUrl(getParameter("baseUrl", "http://127.0.0.1:8001/api"))
    .header("X-Forwarded-For", "#{ip}")
    .disableFollowRedirect();

  const visitor = scenario("anonymous visitor")
    .feed(ips)
    .exec(
      http("GET /health").get("/health").check(status().is(200)),
      http("GET /public/assos-clubs").get("/public/assos-clubs").check(status().is(200)),
      http("GET /legal").get("/legal").check(status().is(200)),
      http("GET /legal/privacy-policy").get("/legal/privacy-policy").check(status().is(200)),
      // Guarded route without a session: exercises the auth guard, must refuse.
      http("GET /organizations (no login)").get("/organizations").check(status().is(401)),
      // Redirects to Authentik's enrolment flow; not followed.
      http("GET /enroll").get("/enroll").check(status().is(302)),
    );

  setUp(
    visitor.injectOpen(
      rampUsersPerSec(1).to(rate).during(30),
      constantUsersPerSec(rate).during(duration),
    ),
  )
    .protocols(protocol)
    .assertions(
      global().failedRequests().percent().lt(parseFloat(getParameter("maxErrorPct", "1"))),
      global().responseTime().percentile(95).lt(parseInt(getParameter("maxP95", "100"))),
    );
});
