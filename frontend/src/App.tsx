import { useState, useRef, useEffect, useCallback, FormEvent, KeyboardEvent } from "react";
import { signIn, signUp, confirmSignUp, signOut, getCurrentSession } from "./auth";
import { EventApiClient } from "./EventApiClient";
import { config } from "./config";

export function App() {
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [authMode, setAuthMode] = useState<"signIn" | "signUp" | "confirm">("signIn");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmCode, setConfirmCode] = useState("");
  const [authError, setAuthError] = useState("");

  const [prompt, setPrompt] = useState("");
  const [lines, setLines] = useState<{ type: "user" | "agent" | "system"; text: string }[]>([]);
  const [isRunning, setIsRunning] = useState(false);
  const [connectionError, setConnectionError] = useState("");

  const clientRef = useRef<EventApiClient | null>(null);
  const terminalRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    getCurrentSession().then((s) => {
      if (s) setIsAuthenticated(true);
    });
  }, []);

  useEffect(() => {
    if (terminalRef.current) {
      terminalRef.current.scrollTop = terminalRef.current.scrollHeight;
    }
  }, [lines]);

  const focusInput = () => inputRef.current?.focus();

  // ---- Auth handlers ----
  const handleSignIn = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError("");
    try {
      await signIn(email, password);
      setIsAuthenticated(true);
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSignUp = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError("");
    try {
      await signUp(email, password);
      setAuthMode("confirm");
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleConfirm = async (e: FormEvent) => {
    e.preventDefault();
    setAuthError("");
    try {
      await confirmSignUp(email, confirmCode);
      setAuthMode("signIn");
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleSignOut = () => {
    signOut();
    clientRef.current?.disconnect();
    setIsAuthenticated(false);
    setLines([]);
  };

  // ---- Streaming ----
  const handleSubmit = useCallback(async () => {
    if (!prompt.trim() || isRunning) return;

    const userPrompt = prompt.trim();
    setPrompt("");
    setLines((prev) => [...prev, { type: "user", text: userPrompt }]);
    setConnectionError("");
    setIsRunning(true);

    const jobId = Date.now().toString();

    try {
      const client = new EventApiClient();
      client.onError((err) => {
        setConnectionError(typeof err === "string" ? err : "WebSocket error");
      });
      await client.connect();
      clientRef.current = client;

      await client.subscribe(`/dialog/${jobId}`, (payload) => {
        if (payload.type === "stream") {
          setLines((prev) => {
            const last = prev[prev.length - 1];
            if (last && last.type === "agent") {
              return [...prev.slice(0, -1), { type: "agent", text: last.text + payload.text }];
            }
            return [...prev, { type: "agent", text: payload.text }];
          });
        } else if (payload.type === "complete") {
          setIsRunning(false);
          setLines((prev) => [...prev, { type: "system", text: "--- completed ---" }]);
          client.disconnect();
        }
      });

      const res = await fetch(config.triggerUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt: userPrompt, jobId }),
      });

      if (!res.ok) throw new Error(`Trigger failed: ${res.status}`);

      setLines((prev) => [...prev, { type: "system", text: `Job ${jobId} started. Waiting for output...` }]);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      setConnectionError(msg);
      setLines((prev) => [...prev, { type: "system", text: `[Error] ${msg}` }]);
      setIsRunning(false);
    }
  }, [prompt, isRunning]);

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSubmit();
    }
  };

  // ---- Auth forms ----
  if (!isAuthenticated) {
    return (
      <div style={styles.authContainer}>
        <div style={styles.authCard}>
          <h1 style={styles.authTitle}>AgentCore Streaming Sample</h1>
          {authMode === "signIn" && (
            <form onSubmit={handleSignIn} style={styles.form}>
              <input type="email" placeholder="Email" value={email}
                onChange={(e) => setEmail(e.target.value)} style={styles.authInput} required />
              <input type="password" placeholder="Password" value={password}
                onChange={(e) => setPassword(e.target.value)} style={styles.authInput} required />
              <button type="submit" style={styles.authButton}>Sign In</button>
              <p style={styles.link} onClick={() => { setAuthMode("signUp"); setAuthError(""); }}>
                Create account
              </p>
            </form>
          )}
          {authMode === "signUp" && (
            <form onSubmit={handleSignUp} style={styles.form}>
              <input type="email" placeholder="Email" value={email}
                onChange={(e) => setEmail(e.target.value)} style={styles.authInput} required />
              <input type="password" placeholder="Password (8+ chars, upper/lower/digit)" value={password}
                onChange={(e) => setPassword(e.target.value)} style={styles.authInput} required />
              <button type="submit" style={styles.authButton}>Sign Up</button>
              <p style={styles.link} onClick={() => { setAuthMode("signIn"); setAuthError(""); }}>
                Back to sign in
              </p>
            </form>
          )}
          {authMode === "confirm" && (
            <form onSubmit={handleConfirm} style={styles.form}>
              <p style={styles.hint}>Verification code sent to {email}</p>
              <input type="text" placeholder="Verification code" value={confirmCode}
                onChange={(e) => setConfirmCode(e.target.value)} style={styles.authInput} required />
              <button type="submit" style={styles.authButton}>Confirm</button>
            </form>
          )}
          {authError && <p style={styles.error}>{authError}</p>}
        </div>
      </div>
    );
  }

  // ---- Terminal UI ----
  return (
    <div style={styles.terminalContainer}>
      <div style={styles.terminalHeader}>
        <span style={styles.terminalTitle}>AgentCore Streaming Sample</span>
        <button onClick={handleSignOut} style={styles.headerButton}>Sign Out</button>
      </div>
      <div ref={terminalRef} style={styles.terminalBody} onClick={focusInput}>
        {lines.length === 0 && !isRunning && (
          <div style={styles.systemLine}>
            Welcome. Type a prompt and press Enter to run Claude Code on AgentCore.
          </div>
        )}
        {lines.map((line, i) => (
          <div key={i} style={styles.lineWrapper}>
            {line.type === "user" && (
              <div style={styles.userLine}>
                <span style={styles.promptSymbol}>{">"} </span>
                <span>{line.text}</span>
              </div>
            )}
            {line.type === "agent" && (
              <div style={styles.agentLine}>{line.text}</div>
            )}
            {line.type === "system" && (
              <div style={styles.systemLine}>{line.text}</div>
            )}
          </div>
        ))}
        {connectionError && <div style={styles.errorLine}>{connectionError}</div>}
        <div style={styles.inputLine}>
          <span style={styles.promptSymbol}>{">"} </span>
          <input
            ref={inputRef}
            type="text"
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={isRunning ? "waiting..." : "Enter a prompt"}
            disabled={isRunning}
            style={styles.terminalInput}
            autoFocus
          />
          {isRunning && <span style={styles.spinner}>|</span>}
        </div>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  authContainer: {
    display: "flex",
    justifyContent: "center",
    alignItems: "center",
    minHeight: "100vh",
    background: "#0d1117",
    fontFamily: "'SF Mono', 'Fira Code', 'Cascadia Code', monospace",
  },
  authCard: {
    background: "#161b22",
    border: "1px solid #30363d",
    borderRadius: 8,
    padding: "40px 32px",
    width: 380,
  },
  authTitle: {
    fontSize: 18,
    fontWeight: 600,
    color: "#e6edf3",
    marginBottom: 24,
    textAlign: "center" as const,
  },
  form: { display: "flex", flexDirection: "column" as const, gap: 12 },
  authInput: {
    padding: "10px 12px",
    fontSize: 14,
    background: "#0d1117",
    color: "#e6edf3",
    border: "1px solid #30363d",
    borderRadius: 6,
    outline: "none",
    fontFamily: "inherit",
  },
  authButton: {
    padding: "10px 20px",
    fontSize: 14,
    background: "#238636",
    color: "#fff",
    border: "none",
    borderRadius: 6,
    cursor: "pointer",
    fontFamily: "inherit",
    fontWeight: 600,
  },
  link: { color: "#58a6ff", cursor: "pointer", fontSize: 13, textAlign: "center" as const },
  hint: { fontSize: 13, color: "#8b949e" },
  error: { color: "#f85149", fontSize: 13, marginTop: 12, textAlign: "center" as const },
  terminalContainer: {
    display: "flex",
    flexDirection: "column" as const,
    height: "100vh",
    background: "#0d1117",
    fontFamily: "'SF Mono', 'Fira Code', 'Cascadia Code', monospace",
    fontSize: 14,
    color: "#e6edf3",
  },
  terminalHeader: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    padding: "8px 16px",
    background: "#161b22",
    borderBottom: "1px solid #30363d",
    flexShrink: 0,
  },
  terminalTitle: { fontSize: 13, fontWeight: 600, color: "#8b949e" },
  headerButton: {
    padding: "4px 12px",
    fontSize: 12,
    background: "transparent",
    color: "#8b949e",
    border: "1px solid #30363d",
    borderRadius: 4,
    cursor: "pointer",
    fontFamily: "inherit",
  },
  terminalBody: { flex: 1, overflow: "auto", padding: 16, cursor: "text" },
  lineWrapper: { marginBottom: 4 },
  userLine: { color: "#58a6ff", whiteSpace: "pre-wrap" as const, wordBreak: "break-word" as const },
  agentLine: { color: "#e6edf3", whiteSpace: "pre-wrap" as const, wordBreak: "break-word" as const, lineHeight: 1.6 },
  systemLine: { color: "#8b949e", fontStyle: "italic" as const, whiteSpace: "pre-wrap" as const, marginBottom: 8 },
  errorLine: { color: "#f85149", marginBottom: 4 },
  inputLine: { display: "flex", alignItems: "center", marginTop: 8 },
  promptSymbol: { color: "#3fb950", fontWeight: 700, flexShrink: 0 },
  terminalInput: {
    flex: 1,
    background: "transparent",
    border: "none",
    outline: "none",
    color: "#e6edf3",
    fontSize: 14,
    fontFamily: "inherit",
    padding: 0,
  },
  spinner: { color: "#3fb950", marginLeft: 4 },
};
