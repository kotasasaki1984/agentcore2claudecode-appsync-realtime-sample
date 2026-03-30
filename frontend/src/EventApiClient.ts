import { config } from "./config";
import { getIdToken } from "./auth";

type MessageHandler = (payload: { type: string; text: string }) => void;
type ErrorHandler = (error: Event | string) => void;

function encodeAuthProtocol(token: string, host: string): string {
  const encoded = btoa(JSON.stringify({ Authorization: token, host }))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
  return `header-${encoded}`;
}

function getHttpHost(): string {
  return config.eventApiRealtimeEndpoint
    .replace("wss://", "")
    .replace("/event/realtime", "")
    .replace("appsync-realtime-api", "appsync-api");
}

export class EventApiClient {
  private ws: WebSocket | null = null;
  private subscriptions = new Map<string, { id: string; handler: MessageHandler }>();
  private subIdToChannel = new Map<string, string>();
  private errorHandler: ErrorHandler | null = null;
  private authToken = "";
  private pendingSubscribes = new Map<string, { resolve: () => void; reject: (err: Error) => void }>();

  async connect(): Promise<void> {
    const idToken = await getIdToken();
    if (!idToken) throw new Error("Not authenticated");
    this.authToken = idToken;

    const endpoint = config.eventApiRealtimeEndpoint;
    if (!endpoint) throw new Error("Event API endpoint not configured");

    const httpHost = getHttpHost();
    const authProtocol = encodeAuthProtocol(idToken, httpHost);

    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(endpoint, [
        "aws-appsync-event-ws",
        authProtocol,
      ]);

      this.ws.onopen = () => {
        this.ws!.send(JSON.stringify({ type: "connection_init" }));
      };

      this.ws.onmessage = (event) => {
        const data = JSON.parse(event.data);

        switch (data.type) {
          case "connection_ack":
            resolve();
            break;

          case "subscribe_success": {
            const pending = this.pendingSubscribes.get(data.id);
            if (pending) {
              pending.resolve();
              this.pendingSubscribes.delete(data.id);
            }
            break;
          }

          case "subscribe_error": {
            const pending = this.pendingSubscribes.get(data.id);
            if (pending) {
              pending.reject(new Error(data.errors?.[0]?.message || "Subscribe failed"));
              this.pendingSubscribes.delete(data.id);
            }
            this.errorHandler?.(data.errors?.[0]?.message || "Subscribe error");
            break;
          }

          case "data": {
            if (data.event) {
              const parsed = typeof data.event === "string"
                ? JSON.parse(data.event)
                : data.event;
              const channel = this.subIdToChannel.get(data.id) || "";
              const sub = this.subscriptions.get(channel);
              if (sub) sub.handler(parsed);
            }
            break;
          }

          case "error":
            this.errorHandler?.(data.errors?.[0]?.message || "Unknown error");
            break;

          case "ka":
            break;
        }
      };

      this.ws.onerror = (err) => {
        this.errorHandler?.(err);
        reject(err);
      };

      this.ws.onclose = () => {
        this.subscriptions.clear();
        this.subIdToChannel.clear();
        this.pendingSubscribes.clear();
      };
    });
  }

  async subscribe(channel: string, handler: MessageHandler): Promise<string> {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket not connected");
    }

    const id = crypto.randomUUID();
    this.subscriptions.set(channel, { id, handler });
    this.subIdToChannel.set(id, channel);

    const httpHost = getHttpHost();

    return new Promise((resolve, reject) => {
      this.pendingSubscribes.set(id, {
        resolve: () => resolve(id),
        reject,
      });

      this.ws!.send(
        JSON.stringify({
          type: "subscribe",
          id,
          channel,
          authorization: {
            Authorization: this.authToken,
            host: httpHost,
          },
        })
      );
    });
  }

  disconnect(): void {
    this.subscriptions.clear();
    this.subIdToChannel.clear();
    this.pendingSubscribes.clear();
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
  }

  onError(handler: ErrorHandler): void {
    this.errorHandler = handler;
  }
}
