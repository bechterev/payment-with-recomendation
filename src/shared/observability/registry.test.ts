import { describe, expect, it } from 'vitest';
import { MetricsRegistry } from './registry.js';

describe('MetricsRegistry', () => {
  it('counts per label set and renders the Prometheus text format', () => {
    const r = new MetricsRegistry();
    const c = r.counter('http_requests_total', 'Requests served.', ['method', 'status']);

    c.inc({ method: 'GET', status: '200' });
    c.inc({ method: 'GET', status: '200' });
    c.inc({ method: 'POST', status: '422' });

    expect(r.render()).toBe(
      [
        '# HELP http_requests_total Requests served.',
        '# TYPE http_requests_total counter',
        'http_requests_total{method="GET",status="200"} 2',
        'http_requests_total{method="POST",status="422"} 1',
        '',
      ].join('\n'),
    );
  });
  it('renders a counter that was never incremented as a header only', () => {
    const r = new MetricsRegistry();
    r.counter('x_total', 'X.', []);

    expect(r.render()).toBe('# HELP x_total X.\n# TYPE x_total counter\n');
  });
  it('escapes backslashes, quotes and newlines in label values, so a value cannot forge a line', () => {
    const r = new MetricsRegistry();
    r.counter('e_total', 'E.', ['v']).inc({ v: 'a"b\\c\nd 1\nfake_metric 99' });

    const lines = r.render().split('\n');

    expect(lines.filter((l) => l.startsWith('fake_metric'))).toEqual([]);
    expect(lines).toContain('e_total{v="a\\"b\\\\c\\nd 1\\nfake_metric 99"} 1');
  });
  it('refuses a label that was not declared, or a missing one', () => {
    const c = new MetricsRegistry().counter('c_total', 'C.', ['a']);

    expect(() => {
      c.inc({ b: '1' });
    }).toThrow();
    expect(() => {
      c.inc({});
    }).toThrow();
    expect(() => {
      c.inc({ a: '1', b: '2' });
    }).toThrow();
  });
  it('refuses a bad metric name or label name, and a second metric with the same name', () => {
    const r = new MetricsRegistry();

    expect(() => r.counter('bad name', 'x', [])).toThrow();
    expect(() => r.counter('ok_total', 'x', ['bad-label'])).toThrow();
    r.counter('dup_total', 'x', []);
    expect(() => r.counter('dup_total', 'x', [])).toThrow();
  });
  it('builds cumulative histogram buckets with sum and count', () => {
    const r = new MetricsRegistry();
    const h = r.histogram('d_seconds', 'Duration.', ['route'], [0.1, 0.5, 1]);

    h.observe({ route: '/a' }, 0.05);
    h.observe({ route: '/a' }, 0.3);
    h.observe({ route: '/a' }, 2);

    const out = r.render();
    expect(out).toContain('# TYPE d_seconds histogram');
    expect(out).toContain('d_seconds_bucket{route="/a",le="0.1"} 1');
    expect(out).toContain('d_seconds_bucket{route="/a",le="0.5"} 2');
    expect(out).toContain('d_seconds_bucket{route="/a",le="1"} 2');
    expect(out).toContain('d_seconds_bucket{route="/a",le="+Inf"} 3');
    expect(out).toContain('d_seconds_sum{route="/a"} 2.35');
    expect(out).toContain('d_seconds_count{route="/a"} 3');
  });
  it('puts a value exactly on a bucket boundary into that bucket', () => {
    const r = new MetricsRegistry();
    r.histogram('b_seconds', 'B.', [], [1]).observe({}, 1);

    expect(r.render()).toContain('b_seconds_bucket{le="1"} 1');
  });
  it('ignores a negative or non-finite observation instead of corrupting the sum', () => {
    const r = new MetricsRegistry();
    const h = r.histogram('n_seconds', 'N.', [], [1]);

    h.observe({}, -1);
    h.observe({}, Number.NaN);
    h.observe({}, Infinity);

    expect(r.render()).not.toContain('n_seconds_count');
  });
  it('requires histogram buckets to be ascending', () => {
    expect(() => new MetricsRegistry().histogram('h_seconds', 'H.', [], [1, 0.5])).toThrow();
    expect(() => new MetricsRegistry().histogram('h2_seconds', 'H.', [], [])).toThrow();
  });
});
