/**
 * HPA Validation Load Test
 *
 * This k6 script validates Kubernetes Horizontal Pod Autoscaler (HPA) behavior
 * by generating load to trigger scale-up, then reducing load to observe scale-down.
 *
 * Usage:
 *   # Via port-forward (minikube/dev)
 *   kubectl port-forward svc/api-service 3001:3001 &
 *   k6 run tests/load/hpa-validation.js
 *
 *   # Via ingress URL (production-like)
 *   API_URL=https://rag-widget.local k6 run tests/load/hpa-validation.js
 *
 * Monitoring (run in separate terminal):
 *   watch -n 5 'kubectl get hpa api-service-hpa && echo "---" && kubectl get pods -l app=api-service'
 */

import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

// Custom metrics for detailed analysis
const errorRate = new Rate('errors');
const healthCheckDuration = new Trend('health_check_duration');

export const options = {
  stages: [
    // Phase 1: Ramp up to generate CPU load (should exceed 70% threshold)
    { duration: '2m', target: 50 },   // Ramp up to 50 VUs over 2 minutes
    { duration: '5m', target: 50 },   // Sustain 50 VUs - watch HPA scale up

    // Phase 2: Ramp down to trigger scale-down
    { duration: '1m', target: 5 },    // Ramp down to 5 VUs over 1 minute
    { duration: '12m', target: 5 },   // Sustain low load - HPA needs 5+ minutes to scale down

    // Phase 3: Clean shutdown
    { duration: '1m', target: 0 },    // Ramp down to 0
  ],

  thresholds: {
    // Allow some slack during scaling events
    http_req_duration: ['p(95)<1000'],  // 95% of requests should be under 1s
    http_req_failed: ['rate<0.05'],     // Allow 5% errors during scaling
    errors: ['rate<0.05'],              // Custom error rate threshold
  },

  // Summary configuration
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)', 'p(99)'],
};

// Configuration from environment variables
const BASE_URL = __ENV.API_URL || 'http://localhost:3001';

export default function () {
  // Hit the health endpoint (no auth required, lightweight)
  const liveRes = http.get(`${BASE_URL}/api/health/live`);

  check(liveRes, {
    'liveness status is 200': (r) => r.status === 200,
    'liveness response is ok': (r) => {
      try {
        const body = JSON.parse(r.body);
        return body.status === 'ok';
      } catch {
        return false;
      }
    },
  });

  errorRate.add(liveRes.status !== 200);
  healthCheckDuration.add(liveRes.timings.duration);

  // Also check readiness endpoint periodically
  if (Math.random() < 0.1) {  // 10% of requests check readiness
    const readyRes = http.get(`${BASE_URL}/api/health/ready`);

    check(readyRes, {
      'readiness status is 200': (r) => r.status === 200,
      'readiness shows database connected': (r) => {
        try {
          const body = JSON.parse(r.body);
          return body.status === 'ready' && body.database === 'connected';
        } catch {
          return false;
        }
      },
    });

    errorRate.add(readyRes.status !== 200);
  }

  // Small delay to control request rate
  // Adjust this to increase/decrease CPU load
  sleep(0.1);
}

// Lifecycle hooks for logging
export function setup() {
  console.log('='.repeat(60));
  console.log('HPA Validation Load Test Starting');
  console.log('='.repeat(60));
  console.log(`Target URL: ${BASE_URL}`);
  console.log('');
  console.log('Test Phases:');
  console.log('  1. Ramp up (2m): 0 -> 50 VUs');
  console.log('  2. Sustain high (5m): 50 VUs - expect HPA scale-up');
  console.log('  3. Ramp down (1m): 50 -> 5 VUs');
  console.log('  4. Sustain low (12m): 5 VUs - expect HPA scale-down');
  console.log('  5. Shutdown (1m): 5 -> 0 VUs');
  console.log('');
  console.log('Monitor HPA in another terminal:');
  console.log('  watch -n 5 \'kubectl get hpa api-service-hpa && echo "---" && kubectl get pods -l app=api-service\'');
  console.log('='.repeat(60));

  // Verify endpoint is accessible before starting
  const testRes = http.get(`${BASE_URL}/api/health/live`);
  if (testRes.status !== 200) {
    console.error(`WARNING: Health endpoint returned ${testRes.status}`);
    console.error('Ensure the API service is running and accessible');
  }

  return { startTime: new Date().toISOString() };
}

export function teardown(data) {
  console.log('='.repeat(60));
  console.log('HPA Validation Load Test Complete');
  console.log('='.repeat(60));
  console.log(`Started: ${data.startTime}`);
  console.log(`Ended: ${new Date().toISOString()}`);
  console.log('');
  console.log('Next Steps:');
  console.log('  1. Review HPA scaling events: kubectl describe hpa api-service-hpa');
  console.log('  2. Check pod events: kubectl get events --sort-by=.lastTimestamp');
  console.log('  3. Document results with screenshots');
  console.log('='.repeat(60));
}
