// The Inbox page on synthetic data, inside a stand-in for BB's window: the
// sidebar's navigation with the Inbox entry and its count, and the title bar
// with the page's breadcrumb. Acting on an item takes it out of the list, as
// BB's own data would. Routes live in the hash: #/, #/merge, #/item/<id>.
import { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Icon } from "../components/ui/icon";
import { inboxRoutePath, itemLine, parseInboxRoute, type InboxRoute } from "../src/inbox-model";
import type { InboxAutoChange } from "../src/inbox-auto";
import { InboxPage, type InboxHost } from "../src/InboxPage";
import type { Decisions } from "../src/useDecisions";
import { WAITING_LABEL, waitingCounts, type WaitingItem } from "../src/waiting";
import { DEMO_ANSWERS, DEMO_ASKS, DEMO_AUTO_PICKS, DEMO_CHAT, DEMO_ITEMS, DEMO_NOW, DEMO_PROJECTS } from "./fixtures";

const pause = (ms = 450) => new Promise((resolve) => setTimeout(resolve, ms));

function useHashRoute(): [InboxRoute, (route: InboxRoute) => void] {
  const read = () => parseInboxRoute(window.location.hash.replace(/^#\/?/, ""));
  const [route, setRoute] = useState(read);
  useEffect(() => {
    const onHash = () => setRoute(read());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);
  return [route, (next) => {
    window.location.hash = `/${inboxRoutePath(next).split("/").map(encodeURIComponent).join("/")}`;
  }];
}

function Chat({ threadId }: { threadId: string }) {
  const messages = DEMO_CHAT[threadId] ?? [];
  return (
    <div className="demo-chat">
      <div className="demo-chat-inner">
        {messages.map((message, index) => (
          <div key={index} className={message.who === "you" ? "demo-bubble demo-bubble--you" : "demo-bubble"}>
            {message.text}
          </div>
        ))}
      </div>
    </div>
  );
}

function ProviderMark({ providerId, className }: { providerId: string; className?: string }) {
  return (
    <span className={className} title={providerId === "agent-a" ? "Agent A" : "Agent B"}>
      <Icon name="Bot" className={className} aria-hidden="true" />
    </span>
  );
}

function Demo() {
  const [route, go] = useHashRoute();
  const [items, setItems] = useState<WaitingItem[]>(DEMO_ITEMS);
  const [toasts, setToasts] = useState<{ id: number; tone: string; title: string; description?: string }[]>([]);
  const live = useRef({ go, route });
  live.current = { go, route };
  const drop = (match: (item: WaitingItem) => boolean) => setItems((current) => current.filter((item) => !match(item)));

  const decisions = useMemo<Decisions>(
    () => ({
      state: { status: "ready", projects: [], checkedAt: DEMO_NOW, refreshError: null },
      count: 0,
      overdue: 0,
      refresh: () => pause(300).then(() => undefined),
      answer: async (_projectId, taskId) => {
        await pause();
        drop((item) => item.id === `task:${taskId}`);
        return { outcome: "delivered", threadId: "thr_demo", detail: null };
      },
      closeAnsweredElsewhere: async (_projectId, taskId) => {
        await pause();
        drop((item) => item.id === `task:${taskId}`);
      },
      sweep: async () => {
        await pause(300);
        return { supported: true, cleared: [], failed: [] };
      },
      retryDelivery: async (_projectId, taskId) => {
        await pause();
        drop((item) => item.id === `answer:${taskId}`);
        return { outcome: "delivered", threadId: "thr_demo", detail: null };
      },
      acknowledgeDelivery: async (_projectId, taskId) => {
        await pause();
        drop((item) => item.id === `answer:${taskId}`);
      },
    }),
    [],
  );

  // The demo's switch only turns; nothing here answers by itself.
  const [autoState, setAutoState] = useState({ enabled: false, questions: true, approvals: false, recent: DEMO_AUTO_PICKS });
  const auto = { state: autoState, set: async (change: InboxAutoChange) => setAutoState((current) => ({ ...current, ...change })) };

  const host = useMemo<InboxHost>(() => {
    const settleThread = async (threadId: string) => {
      await pause();
      drop((item) => item.id === `thread:${threadId}`);
    };
    return {
      go: (target) => live.current.go(target),
      openThread: (threadId) => window.alert(`BB would open thread ${threadId} here.`),
      openUrl: (url) => window.alert(`BB would open ${url} here.`),
      taskHref: (taskKey) => `#/task/${taskKey}`,
      Chat,
      Markdown: ({ content, className }) => <p className={`whitespace-pre-wrap ${className ?? ""}`}>{content}</p>,
      ProviderMark,
      projectName: (projectId) => DEMO_PROJECTS[projectId] ?? null,
      asks: async (threadId) => {
        await pause(200);
        return DEMO_ASKS[threadId] ?? null;
      },
      resolveAsk: settleThread,
      sendMessage: settleThread,
      retryRun: settleThread,
      markSeen: settleThread,
      answers: async () => ({ days: 21, answers: DEMO_ANSWERS }),
      attachShots: async (_taskId, files) => {
        await pause();
        return files.map((file, index) => ({ id: `demo-${index}`, name: file.name }));
      },
      merge: async (environmentId) => {
        await pause(700);
        drop((item) => item.id === `merge:${environmentId}`);
      },
      notify: (tone, title, description) => {
        const id = Date.now() + Math.random();
        setToasts((current) => [...current, { id, tone, title, description }]);
        setTimeout(() => setToasts((current) => current.filter((toast) => toast.id !== id)), 3200);
      },
      now: () => DEMO_NOW,
    };
  }, []);

  const counts = waitingCounts(items);
  const open = route.page === "item" ? items.find((item) => item.id === route.id) : undefined;

  return (
    <div className="demo-window">
      <aside className="demo-sidebar" aria-label="BB sidebar (stand-in)">
        <div className="demo-nav">
          <div className="demo-nav-row"><Icon name="MessageSquarePlus" className="demo-nav-icon" />New thread</div>
          <button type="button" className="demo-nav-row demo-nav-row--active" onClick={() => go({ page: "list", kind: null })}>
            <Icon name="Inbox" className="demo-nav-icon" />
            Inbox
            {counts.all > 0 ? <span className={counts.overdue > 0 || counts.fix > 0 ? "demo-badge demo-badge--critical" : "demo-badge"}>{counts.all}</span> : null}
          </button>
          <div className="demo-nav-row"><Icon name="Zap" className="demo-nav-icon" />Discord intake</div>
          <div className="demo-nav-row"><Icon name="Workflow" className="demo-nav-icon" />Factory</div>
          <div className="demo-nav-row"><Icon name="Settings" className="demo-nav-icon" />Customize</div>
        </div>
        <div className="demo-find"><Icon name="Search" className="demo-nav-icon" />Find a thread or task</div>
        <p className="demo-heading">Threads</p>
        {["Inbox page: list, item and dock", "Count sheet export", "Publish the usage tracker 0.2 release", "Tidy the restock toolbar", "Year-end close checklist", "Seat pricing copy"].map((title) => (
          <div key={title} className="demo-thread">{title}</div>
        ))}
      </aside>
      <main className="demo-main">
        <div className="demo-titlebar">
          <Icon name="Inbox" className="demo-nav-icon" />
          {/* As BB draws it: the panel's name, then the page's crumbs. A phone's title bar shows the name alone. */}
          <span className="demo-crumb demo-crumb--here">Inbox</span>
          {open === undefined ? null : (
            <span className="demo-crumbs">
              <span className="demo-crumb-sep">/</span>
              <button type="button" className="demo-crumb" onClick={() => go({ page: "list", kind: open.kind })}>{WAITING_LABEL[open.kind]}</button>
              <span className="demo-crumb-sep">›</span>
              <span className="demo-crumb demo-crumb--here">{itemLine(open).title}</span>
            </span>
          )}
        </div>
        <div className="demo-page" data-bb-plugin="cursor-sidebar">
          <InboxPage route={route} items={items} decisions={decisions} auto={auto} threadsLoading={false} host={host} />
        </div>
      </main>
      <div className="demo-toasts" aria-live="polite">
        {toasts.map((toast) => (
          <div key={toast.id} className="demo-toast" data-tone={toast.tone}>
            <strong>{toast.title}</strong>
            {toast.description ? <span>{toast.description}</span> : null}
          </div>
        ))}
      </div>
    </div>
  );
}

const theme = new URLSearchParams(window.location.search).get("theme");
if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
createRoot(document.getElementById("root")!).render(<Demo />);
