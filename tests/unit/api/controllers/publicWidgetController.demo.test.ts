/**
 * Wave 0 stub — publicWidgetController.demo.test.ts
 * Owner: 17-02 / Task 2 / Wave 2
 *
 * These are placeholder tests (it.todo) that will be filled in by plan 17-02.
 * Tests specifically cover the SERVER-SIDE anonymous message-cap (DEMO-02).
 * The cap is enforced in sendWidgetMessage via ChatMessage.count, NOT by the client.
 */

describe('publicWidgetController — server-side anonymous message cap (DEMO-02)', () => {
  describe('sendWidgetMessage — demo session message cap', () => {
    it.todo('X-Demo-Messages-Remaining header is decremented on each demo session message');

    it.todo(
      'cap fires SERVER-SIDE at ANONYMOUS_MESSAGE_CAP — answer still returned, X-Demo-Messages-Remaining header = 0'
    );

    it.todo('cap is enforced by ChatMessage.count in sendWidgetMessage, not by a client-supplied count');

    it.todo('non-demo widget requests receive no X-Demo-Messages-Remaining cap header');
  });

  describe('sendWidgetMessage — cap boundary conditions', () => {
    it.todo('first message on a demo session sets X-Demo-Messages-Remaining to (cap - 1)');

    it.todo('message at cap boundary: response returned, remaining = 0, cap NOT exceeded on this call');

    it.todo('message beyond cap: returns cap-exceeded response with X-Demo-Messages-Remaining: 0');
  });
});
