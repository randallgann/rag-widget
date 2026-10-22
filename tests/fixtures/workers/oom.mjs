// Test worker: exhausts its heap limit (a resource-limit kill is a worker_crash).
const hoard = [];
for (;;) hoard.push(new Array(1e6).fill(Math.random()));
