/**
 * A very small metrics registry that renders the Prometheus text format.
 * Counters and histograms only, with fixed, declared label names. Label VALUES must come from small
 * known sets (route patterns, status codes, error codes), never from user input: every distinct
 * combination is a series kept in memory.
 */

const NAME = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const LABEL = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

const escapeValue = (value: string): string =>
  value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n');
const escapeHelp = (text: string): string => text.replaceAll('\\', '\\\\').replaceAll('\n', '\\n');

type Labels = Readonly<Record<string, string>>;

const keyOf = (names: readonly string[], labels: Labels): string => {
  const given = Object.keys(labels);
  if (given.length !== names.length || !names.every((n) => Object.hasOwn(labels, n))) {
    throw new Error(`labels must be exactly: ${names.join(', ')}`);
  }
  return names.map((n) => `${n}="${escapeValue(labels[n] ?? '')}"`).join(',');
};
const withLe = (key: string, le: string): string => `${key.length > 0 ? `${key},` : ''}le="${le}"`;
const braces = (key: string): string => (key.length > 0 ? `{${key}}` : '');

interface Metric {
  render(): string[];
}

export class Counter implements Metric {
  private readonly series = new Map<string, number>();
  constructor(
    private readonly name: string,
    private readonly help: string,
    private readonly labelNames: readonly string[],
  ) {}

  inc(labels: Labels = {}, by = 1): void {
    const key = keyOf(this.labelNames, labels);
    this.series.set(key, (this.series.get(key) ?? 0) + by);
  }

  render(): string[] {
    return [
      `# HELP ${this.name} ${escapeHelp(this.help)}`,
      `# TYPE ${this.name} counter`,
      ...[...this.series].map(([key, value]) => `${this.name}${braces(key)} ${String(value)}`),
    ];
  }
}

interface HistogramSeries {
  buckets: number[];
  sum: number;
  count: number;
}

export class Histogram implements Metric {
  private readonly series = new Map<string, HistogramSeries>();
  constructor(
    private readonly name: string,
    private readonly help: string,
    private readonly labelNames: readonly string[],
    private readonly bounds: readonly number[],
  ) {}

  observe(labels: Labels, value: number): void {
    if (!Number.isFinite(value) || value < 0) return;
    const key = keyOf(this.labelNames, labels);
    const s = this.series.get(key) ?? {
      buckets: this.bounds.map(() => 0),
      sum: 0,
      count: 0,
    };
    this.bounds.forEach((bound, i) => {
      if (value <= bound) s.buckets[i] = (s.buckets[i] ?? 0) + 1;
    });
    s.sum += value;
    s.count += 1;
    this.series.set(key, s);
  }

  render(): string[] {
    const lines = [`# HELP ${this.name} ${escapeHelp(this.help)}`, `# TYPE ${this.name} histogram`];
    for (const [key, s] of this.series) {
      this.bounds.forEach((bound, i) => {
        lines.push(`${this.name}_bucket{${withLe(key, String(bound))}} ${String(s.buckets[i])}`);
      });
      lines.push(`${this.name}_bucket{${withLe(key, '+Inf')}} ${String(s.count)}`);
      lines.push(`${this.name}_sum${braces(key)} ${String(Number(s.sum.toFixed(9)))}`);
      lines.push(`${this.name}_count${braces(key)} ${String(s.count)}`);
    }
    return lines;
  }
}

export class MetricsRegistry {
  private readonly metrics = new Map<string, Metric>();

  counter(name: string, help: string, labelNames: readonly string[]): Counter {
    return this.add(name, labelNames, new Counter(name, help, labelNames));
  }

  histogram(
    name: string,
    help: string,
    labelNames: readonly string[],
    bounds: readonly number[],
  ): Histogram {
    const ascending =
      bounds.length > 0 && bounds.every((b, i) => i === 0 || b > (bounds[i - 1] ?? 0));
    if (!ascending) throw new Error('histogram buckets must be non-empty and ascending');
    return this.add(name, labelNames, new Histogram(name, help, labelNames, bounds));
  }

  render(): string {
    return [...this.metrics.values()].flatMap((m) => m.render()).join('\n') + '\n';
  }

  private add<T extends Metric>(name: string, labelNames: readonly string[], metric: T): T {
    if (!NAME.test(name) || !labelNames.every((l) => LABEL.test(l) && l !== 'le')) {
      throw new Error(`invalid metric or label name: ${name}`);
    }
    if (this.metrics.has(name)) throw new Error(`metric already registered: ${name}`);
    this.metrics.set(name, metric);
    return metric;
  }
}
