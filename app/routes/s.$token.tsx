import { useFetcher, useLoaderData } from "react-router";
import type { MetaFunction } from "react-router";
import type { Route } from "./+types/s.$token";
import { getDocumentByToken, updateDocument, verifySharePassword } from "~/lib/document.server";
import { isRoomLive, shouldRejectContentWrite } from "~/lib/ws-notify.server";
import { appError } from "~/lib/errors";
import { getWebSocketUrl, getPublicOrigin } from "~/lib/url.server";
import { getSessionUser } from "~/lib/auth.server";
import { sendMentionNotification } from "~/lib/email.server";
import { db, prep } from "~/lib/db.server";
import { userHasDocAccess } from "~/lib/doc-access.server";
import { capMentionBody } from "~/lib/doc-mention-authz.server";
import { getClientIp, getRateLimitKey, checkRateLimit } from "~/lib/rate-limit.server";
import { signSharePasswordCookie, verifySharePasswordCookie } from "~/lib/share-password.server";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { LazyEditor } from "~/components/LazyEditor";
import type { Peer } from "~/components/Editor";
import { useDocTypeExtension } from "~/extensions/hooks";
import { Toolbar } from "~/components/Toolbar";
import { PMToolbar } from "~/components/PMToolbar";
import { ProseMirrorEditor } from "~/components/ProseMirrorEditor";
import type { PMActiveState, TrackChangesActiveState } from "~/components/editor/types";
import { LinkModal } from "~/components/LinkModal";

// ProseMirror is the default editor on this branch. Set VITE_PM_EDITOR=0 to
// fall back to the legacy CodeMirror editor.
const USE_PM = import.meta.env.VITE_PM_EDITOR !== "0";
import { PresenceIndicator } from "~/components/PresenceIndicator";
import { CommentPopup } from "~/components/CommentPopup";
import { TrackChangePopup } from "~/components/TrackChangePopup";
import { DocActionBar, floatingBubbleBtnStyle } from "~/components/DocActionBar";
import type { ConnectionStatus } from "~/components/DocActionBar";
import type { ResolvedThread } from "~/components/comment-decorations";
import { LogoIcon } from "~/components/icons";
import { getDocumentType } from "~/lib/templates";
import { EPOCH_PARAM } from "~/lib/restore-epoch";

// ─── Random guest names ──────────────────────────────────────

const BIRDS = [
  "Perdiz","Pato","Cisne","Piuquén","Caiquén","Caranca","Canquén","Quetru",
  "Codorniz","Faisán","Flamenco","Pimpollo","Picurio","Huala","Blanquillo",
  "Paloma","Torcaza","Tórtola","Tortolita","Pirincho","Cuclillo","Picaflor",
  "Pidén","Tagüita","Pidencito","Tagua","Chorlo","Queltehue","Pilpilén",
  "Chorlito","Zarapito","Playero","Becacina","Pitotoy","Perdicita","Rayador",
  "Gaviota","Gaviotín","Pingüino","Albatros","Golondrina","Piquero","Yeco",
  "Cormorán","Pelícano","Garza","Bandurria","Cóndor","Jote","Bailarín",
  "Peuquito","Peuco","Aguilucho","Águila","Lechuza","Tucúquere","Concón",
  "Chuncho","Pequén","Carpinterito","Pitío","Traro","Carancho","Tiuque",
  "Cernícalo","Halcón","Perico","Cotorra","Cachaña","Choroy","Tricahue",
  "Turca","Chucao","Churrín","Bandurrilla","Patagón","Rayadito","Tijeral",
  "Birro","Cachudito","Picabuey","Pintaguá","Burlisto","Pitajo","Colegial",
  "Run-run","Diucón","Mero","Mosqueta","Verderón","Cuervo","Chercán",
  "Zorzalito","Zorzal","Tenca","Gorrión","Jilguero","Chincol","Mirlo",
  "Tordo","Trile","Piranga","Tangara","Chirihue","Cometocino","Diuca",
  "Semillero","Negrillo","Pizarrita","Monterita","Naranjero","Celestino",
];
const PALETTE = [
  "#AF3029", "#205EA6", "#66800B", "#D0A215", "#5E409D", "#A02F6F", // allow-hex: per-user author hue
  "#24837B", "#879A39", "#DA702C", "#4385BE", "#3AA99F", "#D14D41", // allow-hex: per-user author hue
];

function secureRandomInt(maxExclusive: number): number {
  if (!Number.isInteger(maxExclusive) || maxExclusive <= 0) {
    throw new Error("maxExclusive must be a positive integer");
  }
  const maxUint32 = 0x1_0000_0000;
  const limit = maxUint32 - (maxUint32 % maxExclusive);
  const buf = new Uint32Array(1);
  do {
    crypto.getRandomValues(buf);
  } while (buf[0] >= limit);
  return buf[0] % maxExclusive;
}

function randomGuestIdentity() {
  const name = BIRDS[secureRandomInt(BIRDS.length)];
  const color = PALETTE[secureRandomInt(PALETTE.length)];
  return { name, color };
}

function hashCode(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(31, h) + s.charCodeAt(i)) | 0;
  return h;
}

// ─── Route ───────────────────────────────────────────────────

export const meta: MetaFunction<typeof loader> = ({ loaderData }) => {
  const d = loaderData as { document?: { title?: string }; docTitle?: string } | undefined;
  const title = d?.document?.title ?? d?.docTitle ?? "Document";
  return [{ title: `${title} — loica` }];
};

function parseCookies(header: string): Record<string, string> {
  return Object.fromEntries(
    header.split(";").flatMap((part) => {
      const trimmed = part.trim();
      const eq = trimmed.indexOf("=");
      if (eq === -1) return [];
      const key = trimmed.slice(0, eq).trim();
      const val = trimmed.slice(eq + 1).trim();
      return [[key, decodeURIComponent(val)]];
    })
  );
}

function isPasswordAuthenticated(request: Request, token: string, passwordHash: string): boolean {
  const cookieHeader = request.headers.get("Cookie") ?? "";
  const cookies = parseCookies(cookieHeader);
  return verifySharePasswordCookie(db, token, passwordHash, cookies[`__share_pwd_${token}`]);
}

export async function loader({ request, params }: Route.LoaderArgs) {
  const result = getDocumentByToken(params.token);
  if (!result) throw appError("link_invalid");

  const url = new URL(request.url);
  const trackChanges = url.searchParams.get("track") === "1";

  // If password protected, check if user is authenticated
  if (result.hasPassword && !isPasswordAuthenticated(request, params.token, result.document.share_password_hash ?? "")) {
    return {
      needsPassword: true,
      docTitle: result.document.title,
      shareToken: params.token,
    };
  }

  // A logged-in user who opens a share link they don't own should still be
  // identified by their real account, not as an anonymous guest.
  const sessionUser = getSessionUser(request);

  // The password hash must never reach the browser: a weak password could be
  // cracked offline. Clients only need to know a password exists (hasPassword).
  const { share_password_hash: _passwordHash, ...publicDocument } = result.document;

  return {
    document: publicDocument,
    mode: result.mode,
    shareToken: params.token,
    trackChanges,
    externalEmail: result.externalEmail ?? null,
    sessionUser: sessionUser ? { id: sessionUser.id, name: sessionUser.name } : null,
    wsUrl: getWebSocketUrl(request),
  };
}

export async function action({ request, params }: Route.ActionArgs) {
  const form = await request.formData();
  const intent = form.get("intent");

  // Handle password verification
  if (intent === "verify-password") {
    const ip = getClientIp(request);
    // Keyed by IP and, separately, by token — so a distributed attacker
    // rotating source IPs can't bypass the limit by spreading guesses
    // against one link across many addresses.
    const ipLimit = checkRateLimit(ip, { windowMs: 15 * 60 * 1000, max: 10, prefix: "share-pwd-ip" });
    const tokenLimit = checkRateLimit(String(params.token), { windowMs: 15 * 60 * 1000, max: 30, prefix: "share-pwd-token" });
    if (!ipLimit.allowed || !tokenLimit.allowed) {
      return { ok: false, error: "Too many attempts. Try again later." };
    }

    const password = String(form.get("password") || "");
    const result = getDocumentByToken(params.token);
    if (!result) throw appError("link_invalid");

    const isValid = await verifySharePassword(result.document.id, password);
    if (!isValid) {
      return { ok: false, error: "Invalid password" };
    }

    // Set cookie to mark password as verified. The value is HMAC-signed over
    // the token and the current password hash (see share-password.server) so
    // it can't be forged by copying a plain "__share_pwd_<token>=1", and it
    // stops verifying the moment the password is changed or removed.
    const useSecureCookie = process.env.SECURE_COOKIE === "true";
    const secure = useSecureCookie ? " Secure;" : "";
    const signedValue = signSharePasswordCookie(db, params.token, result.document.share_password_hash ?? "");
    const setCookie = `__share_pwd_${params.token}=${signedValue}; Path=/; HttpOnly; SameSite=Lax;${secure} Max-Age=2592000`;

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Set-Cookie": setCookie,
      },
    });
  }

  // Handle content save (for public_edit mode)
  const result = getDocumentByToken(params.token);
  if (!result) throw appError("link_invalid");
  if (result.mode !== "public_edit") throw appError("link_view_only");

  if (!isPasswordAuthenticated(request, params.token, result.document.share_password_hash ?? "") && result.hasPassword) {
    throw appError("link_password_required");
  }

  // A logged-in user editing via a share link is still that user — attribute
  // saves and @mention notifications to them, not to an anonymous "guest".
  const sessionUser = getSessionUser(request);

  // Send @mention notification emails. Only logged-in users can resolve a
  // mention to a real user id (the picker requires a session), so anonymous
  // guests never reach this branch with a valid mention.
  if (intent === "send-mentions") {
    if (!sessionUser) return { ok: false };
    const rl = checkRateLimit(getRateLimitKey(request, sessionUser.id), { windowMs: 5 * 60 * 1000, max: 20, prefix: "mention" });
    if (!rl.allowed) return { ok: false };
    const body = capMentionBody(String(form.get("body") || ""));
    const mentionRegex = /@\[(.+?)\]\(user:(.+?)\)/g;
    const docUrl = `${getPublicOrigin(request)}/s/${params.token}`;
    let match: RegExpExecArray | null;
    while ((match = mentionRegex.exec(body)) !== null) {
      const mentionedUserId = match[2];
      if (mentionedUserId === sessionUser.id) continue;
      // Only notify users who can actually see this doc — otherwise
      // mentioning an arbitrary user id leaks its title/content to them.
      if (!userHasDocAccess(result.document, mentionedUserId, sessionUser.is_admin)) continue;
      const mentioned = prep<{ email: string; name: string }, [string]>(
        "SELECT email, name FROM users WHERE id = ?"
      ).get(mentionedUserId);
      if (mentioned) {
        sendMentionNotification(
          mentioned.email,
          mentioned.name,
          sessionUser.name,
          result.document.title,
          body,
          docUrl
        );
      }
    }
    return { ok: true };
  }

  const content = form.get("content");
  if (content != null) {
    // See workspace.doc.$id.tsx's identical guard — a live Yjs room owns
    // this doc's content, so a direct write here would just be lost to the
    // room's next debounced save.
    if (shouldRejectContentWrite(true, await isRoomLive(result.document.id))) {
      return { ok: false, error: "Document is being edited live — content not saved." };
    }
    updateDocument(result.document.id, { content: String(content) }, sessionUser?.id ?? "guest");
  }
  return { ok: true };
}

// ─── Password gate component ──────────────────────────────

function PasswordGate({ docTitle, token }: { docTitle: string; token: string }) {
  const fetcher = useFetcher<{ ok: boolean; error?: string }>();
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    fetcher.submit(
      { intent: "verify-password", password },
      { method: "POST" }
    );
  };

  useEffect(() => {
    if (fetcher.data?.ok === true) {
      // Cookie is set — reload to let the loader serve the full document
      window.location.reload();
    } else if (fetcher.data?.ok === false && fetcher.data?.error) {
      setError(fetcher.data.error);
    }
  }, [fetcher.data]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100dvh", background: "color-mix(in srgb, var(--fg) 3%, var(--bg))", justifyContent: "center", alignItems: "center", padding: "1rem" }}>
      <div style={{ display: "flex", flexDirection: "column", gap: "1.5rem", maxWidth: "24rem", width: "100%", padding: "2rem", borderRadius: "0.75rem", border: "1px solid color-mix(in srgb, var(--fg) 15%, transparent)", background: "var(--bg)" }}>
        <div>
          <h1 style={{ margin: "0 0 0.5rem 0", fontSize: "var(--fs-lg)", fontWeight: 700 }}>
            {docTitle}
          </h1>
          <p style={{ margin: "0", fontSize: "var(--fs-sm)", opacity: 0.6 }}>
            This document is password protected
          </p>
        </div>

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: "1rem" }}>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.5rem" }}>
            <label htmlFor="password" style={{ fontSize: "var(--fs-sm)", fontWeight: 500 }}>
              Password
            </label>
            <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", borderRadius: "0.5rem", border: "1px solid color-mix(in srgb, var(--fg) 15%, transparent)", padding: "0 0.75rem", background: "color-mix(in srgb, var(--fg) 3%, transparent)" }}>
              <input
                id="password"
                type={showPassword ? "text" : "password"}
                value={password}
                onChange={(e) => setPassword(e.currentTarget.value)}
                placeholder="Enter password…"
                style={{ flex: 1, border: "none", background: "transparent", padding: "0.75rem 0", outline: "none", fontSize: "var(--fs-sm)" }}
                disabled={fetcher.state !== "idle"}
              />
              <button
                type="button"
                onClick={() => setShowPassword(!showPassword)}
                style={{ border: "none", background: "transparent", cursor: "pointer", padding: "0.5rem", opacity: 0.5, transition: "opacity 0.2s" }}
                disabled={fetcher.state !== "idle"}
              >
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
            {error && <p style={{ margin: "0", fontSize: "var(--fs-xs)", color: "var(--color-error)" }}>{error}</p>}
          </div>

          <button
            type="submit"
            disabled={fetcher.state !== "idle"}
            style={{ padding: "0.75rem 1rem", borderRadius: "0.5rem", border: "1px solid color-mix(in srgb, var(--accent) 25%, transparent)", background: "color-mix(in srgb, var(--accent) 8%, transparent)", color: "var(--accent)", fontWeight: 500, cursor: "pointer", transition: "background-color 0.2s", opacity: fetcher.state !== "idle" ? 0.6 : 1 }}
          >
            {fetcher.state !== "idle" ? "Verifying..." : "Unlock"}
          </button>
        </form>
      </div>
    </div>
  );
}

export default function SharePage() {
  const data = useLoaderData<typeof loader>();
  const needsPassword = 'needsPassword' in data ? data.needsPassword : false;
  const docTitle = 'docTitle' in data ? data.docTitle : undefined;
  const shareToken = 'shareToken' in data ? data.shareToken : undefined;

  const document = !needsPassword ? (data as any).document : null;
  const mode = !needsPassword ? (data as any).mode : null;
  const wsUrl = !needsPassword ? (data as any).wsUrl : null;
  const trackChanges: boolean = !needsPassword ? Boolean((data as any).trackChanges) : false;
  const externalEmail: string | null = !needsPassword ? (data as any).externalEmail : null;
  const sessionUser: { id: string; name: string } | null = !needsPassword ? (data as any).sessionUser : null;
  const isEditable = mode === "public_edit";

  // All hooks must be called unconditionally (rules of hooks)
  const [peers, setPeers] = useState<Peer[]>([]);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>("connecting");
  const [saving, setSaving] = useState(false);
  const randomIdentity = useMemo(() => randomGuestIdentity(), []);
  const guestIdentity = useMemo(() => {
    // A logged-in user keeps their real name/color, even on a share link that
    // wasn't shared with them directly.
    if (sessionUser) {
      return { name: sessionUser.name, color: PALETTE[Math.abs(hashCode(sessionUser.id)) % PALETTE.length] };
    }
    if (externalEmail) {
      return { name: externalEmail, color: PALETTE[Math.abs(hashCode(externalEmail)) % PALETTE.length] };
    }
    return randomIdentity;
  }, [sessionUser, externalEmail, randomIdentity]);

  // Stable id used for comment authorship / isOwn checks. A logged-in user gets
  // their real account id; an anonymous guest falls back to their display name
  // (the only stable handle they have).
  const currentUserId = sessionUser?.id ?? guestIdentity.name;

  if (needsPassword) {
    return <PasswordGate docTitle={docTitle || "Document"} token={shareToken || ""} />;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100dvh", background: "color-mix(in srgb, var(--fg) 3%, var(--bg))" }}>
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          height: "2.5rem",
          padding: "0 1rem",
          borderBottom: "1px solid color-mix(in srgb, var(--fg) 10%, transparent)",
          flexShrink: 0,
        }}
      >
        {/* Left group: logo / title */}
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", minWidth: 0, flex: 1 }}>
          <a
            href="/"
            style={{ display: "flex", alignItems: "center", textDecoration: "none", flexShrink: 0 }}
          >
            <LogoIcon style={{ width: "auto", height: "1rem" }} />
          </a>
          <span style={{ opacity: 0.2, fontSize: "var(--fs-xs)", flexShrink: 0 }}>/</span>
          <span style={{ fontWeight: 600, fontSize: "var(--fs-xs)", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
            {document.title}
          </span>
        </div>
        {/* Right side */}
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexShrink: 0 }}>
          <PresenceIndicator peers={peers} currentUser={guestIdentity} />
          {isEditable && (
            <span style={{ fontSize: "var(--fs-2xs)", textTransform: "uppercase", letterSpacing: "0.03em", display: "inline-flex", alignItems: "center", gap: "0.2rem" }}>
              {saving ? (
                <span style={{ opacity: 0.35 }}>saving…</span>
              ) : (
                <span style={{ opacity: 0.35, display: "inline-flex", alignItems: "center", gap: "0.2rem" }}>
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="var(--color-sage)" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M20 6L9 17l-5-5" />
                  </svg>
                  saved
                </span>
              )}
            </span>
          )}
          <span
            style={{
              fontSize: "var(--fs-2xs)",
              fontWeight: 500,
              textTransform: "uppercase",
              letterSpacing: "0.05em",
              opacity: 0.5,
              border: "1px solid color-mix(in srgb, var(--fg) 15%, transparent)",
              borderRadius: "3px",
              padding: "0.15rem 0.4rem",
              lineHeight: 1,
            }}
          >
            {isEditable ? "public edit" : "view only"}
          </span>
        </div>
      </header>

      {isEditable ? (
        <EditableView
          document={document}
          wsUrl={wsUrl}
          shareToken={shareToken ?? ""}
          guestIdentity={guestIdentity}
          currentUserId={currentUserId}
          onPresenceChange={setPeers}
          onConnectionStatus={setConnectionStatus}
          onSavingChange={setSaving}
        />
      ) : (
        <LiveReadOnlyView
          document={document}
          wsUrl={wsUrl}
          shareToken={shareToken ?? ""}
          guestIdentity={guestIdentity}
          currentUserId={currentUserId}
          onPresenceChange={setPeers}
          onConnectionStatus={setConnectionStatus}
        />
      )}

    </div>
  );
}

// ─── Read-only view with live Yjs sync ─────────────────────

function LiveReadOnlyView({
  document,
  wsUrl,
  shareToken,
  guestIdentity,
  currentUserId,
  onPresenceChange,
  onConnectionStatus,
}: {
  document: { id: string; content: string; restore_epoch: number };
  wsUrl: string;
  shareToken: string;
  guestIdentity: { name: string; color: string };
  currentUserId: string;
  onPresenceChange: (peers: Peer[]) => void;
  onConnectionStatus: (status: ConnectionStatus) => void;
}) {
  const [editorReady, setEditorReady] = useState(false);
  const docType = getDocumentType(document.content || "");
  const wsParams = { token: shareToken, [EPOCH_PARAM]: String(document.restore_epoch) };
  const ExtensionEditor = useDocTypeExtension(docType)?.EditorView ?? null;

  return (
    <>
    <div style={{ flex: 1, display: "flex", overflow: "hidden", minHeight: 0, position: "relative", cursor: "default" }}>
      {!USE_PM && !editorReady && document.content && !ExtensionEditor && (
        <pre
          style={{
            position: "absolute",
            inset: 0,
            zIndex: 1,
            padding: "16px 48px",
            overflow: "auto",
            fontFamily: "var(--font-editor, ui-monospace, monospace)",
            fontSize: "var(--fs-sm)",
            lineHeight: "1.6",
            whiteSpace: "pre-wrap",
            wordWrap: "break-word",
            opacity: 0.5,
            pointerEvents: "none",
            margin: 0,
          }}
        >
          {document.content}
        </pre>
      )}
      {ExtensionEditor ? (
        <ExtensionEditor
          initialContent={document.content}
          onChange={() => {}}
          onReady={() => { setEditorReady(true); }}
          readOnly
          docId={document.id}
          wsUrl={wsUrl}
          wsParams={wsParams}
          currentUserId={currentUserId}
          userInfo={{ name: `${guestIdentity.name} (viewer)`, color: guestIdentity.color }}
          onPresenceChange={onPresenceChange}
          onConnectionStatus={onConnectionStatus}
        />
      ) : USE_PM ? (
        <ProseMirrorEditor
          readOnly
          docId={document.id}
          wsUrl={wsUrl}
          wsParams={wsParams}
          currentUserId={currentUserId}
          userInfo={{ name: `${guestIdentity.name} (viewer)`, color: guestIdentity.color }}
          onPresenceChange={onPresenceChange}
          onConnectionStatus={onConnectionStatus}
          onReady={() => { setEditorReady(true); }}
        />
      ) : (
        <LazyEditor
          initialValue={document.content}
          readOnly
          docId={document.id}
          wsUrl={wsUrl}
          wsParams={wsParams}
          currentUserId={currentUserId}
          userInfo={{ name: `${guestIdentity.name} (viewer)`, color: guestIdentity.color }}
          onPresenceChange={onPresenceChange}
          onConnectionStatus={onConnectionStatus}
          onReady={() => { setEditorReady(true); }}
        />
      )}
    </div>
    <DocActionBar content={document.content} showBranding />
    </>
  );
}

// ─── Public editable view ─────────────────────────────────

function EditableView({
  document,
  wsUrl,
  shareToken,
  guestIdentity,
  currentUserId,
  onPresenceChange,
  onConnectionStatus,
  onSavingChange,
}: {
  document: { id: string; content: string; restore_epoch: number };
  wsUrl: string;
  shareToken: string;
  guestIdentity: { name: string; color: string };
  currentUserId: string;
  onPresenceChange: (peers: Peer[]) => void;
  onConnectionStatus: (status: ConnectionStatus) => void;
  onSavingChange: (saving: boolean) => void;
}) {
  const fetcher = useFetcher();
  const mentionFetcher = useFetcher();
  const sendMention = useCallback(
    (body: string) => { mentionFetcher.submit({ intent: "send-mentions", body }, { method: "post" }); },
    [mentionFetcher]
  );
  const saveTimeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isSaving = fetcher.state !== "idle";

  useEffect(() => { onSavingChange(isSaving); }, [isSaving]);
  const [content, setContent] = useState(document.content);
  const [localConnectionStatus, setLocalConnectionStatus] = useState<ConnectionStatus>("connecting");

  const save = useCallback(
    (c: string) => {
      fetcher.submit({ content: c }, { method: "post" });
    },
    [fetcher]
  );

  // Only the legacy CodeMirror editor and extension editors post content here —
  // their onChange yields the real document text. The PM editor's onChange yields
  // *plaintext* (doc.textContent), so posting it would clobber the markdown
  // projection the ws-server writes from the Yjs binary, dropping image links and
  // every other markdown construct. Mirrors the guard in DocumentContext.save.
  function scheduleSave(c: string) {
    if (saveTimeout.current) clearTimeout(saveTimeout.current);
    saveTimeout.current = setTimeout(() => save(c), 600);
  }

  useEffect(() => {
    return () => {
      if (saveTimeout.current) clearTimeout(saveTimeout.current);
    };
  }, []);

  const [threads, setThreads] = useState<ResolvedThread[]>([]);
  const [focusedThreadId, setFocusedThreadId] = useState<string | null>(null);
  const [commentPopup, setCommentPopup] = useState<{ threadId: string; pos: { x: number; y: number } } | null>(null);
  const [trackPopup, setTrackPopup] = useState<{ changeId: string; pos: { x: number; y: number } } | null>(null);
  const editorMountRef = useRef<HTMLDivElement | null>(null);
  const [focusedSuggestionId, setFocusedSuggestionId] = useState<string | null>(null);
  const [pmActiveState, setPmActiveState] = useState<PMActiveState | null>(null);
  const [trackChangesState, setTrackChangesState] = useState<TrackChangesActiveState | null>(null);
  const [editorReady, setEditorReady] = useState(false);
  const [selectionBubble, setSelectionBubble] = useState<{ top: number; left: number } | null>(null);
  const [linkModal, setLinkModal] = useState<
    | { mode: "add"; initialUrl?: string; onApply: (url: string) => void }
    | { mode: "edit"; initialUrl: string; onApply: (url: string) => void }
    | null
  >(null);
  const editorApi = useRef<{
    getContent: () => string;
    format: (b: string, a: string) => void;
    formatLine: (p: string) => void;
    addComment: (body?: string) => string | undefined;
    addReply: (threadId: string, body: string) => void;
    updateComment: (commentId: string, body: string) => void;
    deleteComment: (commentId: string) => void;
    resolveThread: (threadId: string) => void;
    unresolveThread: (threadId: string) => void;
    acceptChangeById?: (id: string, allIds?: string[]) => void;
    rejectChangeById?: (id: string, allIds?: string[]) => void;
    scrollToPos: (pos: number) => void;
    focus: () => void;
  } | null>(null);


  const docType = getDocumentType(document.content || "");
  const wsParams = { token: shareToken, [EPOCH_PARAM]: String(document.restore_epoch) };
  const ExtensionEditor = useDocTypeExtension(docType)?.EditorView ?? null;

  return (
    <>
      {!ExtensionEditor && (
        USE_PM
          ? <PMToolbar canEdit editorApiRef={editorApi as any} activeState={pmActiveState} trackChangesState={trackChangesState} onLink={() => setLinkModal({ mode: "add", onApply: (url) => { editorApi.current?.format("[", `](${url})`); } })} />
          : <Toolbar
              onFormat={(b, a) => editorApi.current?.format(b, a)}
              onFormatLine={(p) => editorApi.current?.formatLine(p)}
              onLink={() => setLinkModal({
                mode: "add",
                onApply: (url) => { editorApi.current?.format("[", `](${url})`); },
              })}
            />
      )}
      <div style={{ flex: 1, display: "flex", overflow: "hidden", minHeight: 0, position: "relative" }}>
        {!USE_PM && !editorReady && document.content && !ExtensionEditor && (
          <pre
            style={{
              position: "absolute",
              inset: 0,
              zIndex: 1,
              padding: "16px 48px",
              overflow: "auto",
              fontFamily: "var(--font-editor, ui-monospace, monospace)",
              fontSize: "var(--fs-sm)",
              lineHeight: "1.6",
              whiteSpace: "pre-wrap",
              wordWrap: "break-word",
              opacity: 0.5,
              pointerEvents: "none",
              margin: 0,
            }}
          >
            {document.content}
          </pre>
        )}
        {ExtensionEditor ? (
          <ExtensionEditor
            initialContent={document.content}
            onChange={(val) => {
              setContent(val);
              scheduleSave(val);
            }}
            onReady={() => { setEditorReady(true); }}
            docId={document.id}
            wsUrl={wsUrl}
            wsParams={wsParams}
            userInfo={guestIdentity}
            onPresenceChange={onPresenceChange}
            onConnectionStatus={(s) => { setLocalConnectionStatus(s); onConnectionStatus(s); }}
          />
        ) : USE_PM ? (
          <div style={{ flex: 1, position: "relative", minHeight: 0, overflow: "hidden", display: "flex", flexDirection: "column" }}>
            <ProseMirrorEditor
              docId={document.id}
              wsUrl={wsUrl}
              wsParams={wsParams}
              userInfo={guestIdentity}
              currentUserId={currentUserId}
              mountRefOut={editorMountRef}
              onReady={(api) => { editorApi.current = api; setEditorReady(true); }}
              onPresenceChange={onPresenceChange}
              onConnectionStatus={(s) => { setLocalConnectionStatus(s); onConnectionStatus(s); }}
              onChange={(val) => { setContent(val); }}
              onStateChange={setPmActiveState}
              onTrackChangesStateChange={setTrackChangesState}
              onTrackChangeClick={(changeId, pos) => setTrackPopup({ changeId, pos })}
              onThreadsChange={setThreads}
              onThreadClick={(thread, pos) => { setFocusedThreadId(thread.id); setFocusedSuggestionId(null); setCommentPopup({ threadId: thread.id, pos }); }}
              focusedCommentId={focusedThreadId}
              onSelectionChange={(sel) => {
                if (!sel) { setSelectionBubble(null); setFocusedThreadId(null); return; }
                if (sel.to > sel.from) {
                  setSelectionBubble({ top: sel.top, left: sel.left });
                } else {
                  setSelectionBubble(null);
                  setFocusedThreadId(null);
                  // Do NOT close commentPopup here — Y.js awareness transactions
                  // fire cursor-position selection changes after every click, which
                  // would close the popup before the guest can reply. Matches the
                  // authenticated editor path (DocEditorView).
                }
              }}
              autoFocus
            />
            {commentPopup && (() => {
              const thread = threads.find(t => t.id === commentPopup.threadId);
              return thread ? (
                <CommentPopup
                  thread={thread}
                  pos={commentPopup.pos}
                  currentUserId={currentUserId}
                  editorApiRef={editorApi as any}
                  editorRef={editorMountRef}
                  onDismiss={() => { setCommentPopup(null); setFocusedThreadId(null); }}
                  onMention={sendMention}
                />
              ) : null;
            })()}
            {trackPopup && (() => {
              const change = trackChangesState?.changes.find(c => c.ids.includes(trackPopup.changeId));
              return change ? (
                <TrackChangePopup
                  change={change}
                  pos={trackPopup.pos}
                  editorRef={editorMountRef}
                  onAccept={(id) => { editorApi.current?.acceptChangeById?.(id, change.ids); setTrackPopup(null); }}
                  onReject={(id) => { editorApi.current?.rejectChangeById?.(id, change.ids); setTrackPopup(null); }}
                  onDismiss={() => setTrackPopup(null)}
                />
              ) : null;
            })()}
          </div>
        ) : (
          <LazyEditor
            initialValue={document.content}
            onChange={(val) => {
              setContent(val);
              scheduleSave(val);
            }}
            onThreadsChange={setThreads}
            onThreadClick={(thread) => {
                            setFocusedThreadId(thread.id);
              setFocusedSuggestionId(null);
            }}
            onSelectionChange={(sel) => {
              if (sel && sel.to > sel.from) {
                setSelectionBubble({ top: sel.top, left: sel.left });
              } else {
                setSelectionBubble(null);
              }
            }}
            onReady={(api) => { editorApi.current = api; setEditorReady(true); }}
            onEditLink={(currentUrl, apply) => setLinkModal({ mode: "edit", initialUrl: currentUrl, onApply: apply })}
            onPresenceChange={onPresenceChange}
            autoFocus
            docId={document.id}
            wsUrl={wsUrl}
            wsParams={wsParams}
            userInfo={guestIdentity}
            userName={guestIdentity.name}
            onConnectionStatus={(s) => { setLocalConnectionStatus(s); onConnectionStatus(s); }}
          />
        )}

        {selectionBubble && (
          <div
            style={{
              position: "fixed",
              top: selectionBubble.top - 42,
              left: selectionBubble.left,
              zIndex: 60,
              display: "flex",
              gap: "0.25rem",
            }}
          >
            <button
              onMouseDown={(e) => {
                e.preventDefault();
                const newId = editorApi.current?.addComment();
                                setFocusedThreadId(newId ?? null);
                setSelectionBubble(null);
              }}
              style={floatingBubbleBtnStyle}
            >
              + Comment
            </button>
          </div>
        )}

      </div>
      <DocActionBar content={content} connectionStatus={localConnectionStatus} showBranding />
      <LinkModal
        open={linkModal !== null}
        mode={linkModal?.mode ?? "add"}
        initialUrl={linkModal?.initialUrl ?? ""}
        onCancel={() => setLinkModal(null)}
        onSubmit={(url) => {
          linkModal?.onApply(url);
          setLinkModal(null);
        }}
      />
    </>
  );
}
