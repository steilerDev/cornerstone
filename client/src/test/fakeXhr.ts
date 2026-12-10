/**
 * A controllable XMLHttpRequest for upload tests: the test decides when progress, the end of the
 * request body and the response arrive. jsdom's real XHR cannot report upload progress.
 */
export class FakeXhr {
  static instances: FakeXhr[] = [];
  private static original: typeof XMLHttpRequest | undefined;

  static install(): void {
    FakeXhr.instances = [];
    FakeXhr.original = globalThis.XMLHttpRequest;
    globalThis.XMLHttpRequest = FakeXhr as unknown as typeof XMLHttpRequest;
  }

  static uninstall(): void {
    if (FakeXhr.original) globalThis.XMLHttpRequest = FakeXhr.original;
    FakeXhr.instances = [];
  }

  /** The most recently created request. */
  static get last(): FakeXhr {
    const xhr = FakeXhr.instances[FakeXhr.instances.length - 1];
    if (!xhr) throw new Error('no XMLHttpRequest was created');
    return xhr;
  }

  method = '';
  url = '';
  headers: Record<string, string> = {};
  responseType: XMLHttpRequestResponseType = '';
  body: unknown = undefined;
  sent = false;
  aborted = false;
  status = 0;
  responseText = '';

  upload: {
    onprogress:
      ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null;
    onload: (() => void) | null;
  } = { onprogress: null, onload: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;

  constructor() {
    FakeXhr.instances.push(this);
  }

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  send(body: unknown): void {
    this.sent = true;
    this.body = body;
  }

  abort(): void {
    this.aborted = true;
    this.onabort?.();
  }

  // ── Test controls ────────────────────────────────────────────────────────────

  progress(loaded: number, total: number, lengthComputable = true): void {
    this.upload.onprogress?.({ lengthComputable, loaded, total });
  }

  /** The last byte of the body left the browser. */
  finishSending(): void {
    this.upload.onload?.();
  }

  respond(status: number, body: unknown): void {
    this.status = status;
    this.responseText = typeof body === 'string' ? body : JSON.stringify(body);
    this.onload?.();
  }

  fail(): void {
    this.onerror?.();
  }
}
