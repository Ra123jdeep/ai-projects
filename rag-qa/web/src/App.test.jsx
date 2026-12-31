import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import App, { EXAMPLE_QUESTIONS } from "./App.jsx";

function mockFetchSequence(handlers) {
  globalThis.fetch = vi.fn(async (url, options) => {
    for (const handler of handlers) {
      if (handler.match(url, options)) {
        return {
          ok: handler.ok ?? true,
          status: handler.status ?? 200,
          json: async () => handler.body
        };
      }
    }
    throw new Error(`Unexpected fetch to ${url}`);
  });
}

function authenticatedHandlers(
  extra = [],
  healthBody = { status: "ok", offline: true, provider: "offline-router", rag_service: { ok: true } },
  user = { username: "asha", employee_id: "emp-001", name: "Asha Rao", role: "employee" }
) {
  return [
    {
      match: (url) => url.endsWith("/health"),
      body: healthBody
    },
    {
      match: (url) => url.endsWith("/auth/me"),
      body: { user }
    },
    ...extra
  ];
}

describe("HR Policy Assistant UI", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-theme");
  });

  it("shows login page when unauthenticated, handles wrong password, and logs in", async () => {
    mockFetchSequence([
      {
        match: (url) => url.endsWith("/health"),
        body: { status: "ok", offline: true, provider: "offline-router", rag_service: { ok: true } }
      },
      {
        match: (url) => url.endsWith("/auth/me"),
        ok: false,
        status: 401,
        body: { error: "Authentication required." }
      },
      {
        match: (url) => url.endsWith("/auth/login"),
        ok: false,
        status: 401,
        body: { error: "Invalid username or password." }
      }
    ]);

    render(<App />);
    expect(await screen.findByRole("form", { name: "Sign in" })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText("Username"), { target: { value: "asha" } });
    fireEvent.change(screen.getByLabelText("Password"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Sign in" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Invalid username or password.");
  });

  it("shows logged-in user & role, removes employee selector, and handles Logout", async () => {
    mockFetchSequence(
      authenticatedHandlers([
        {
          match: (url) => url.endsWith("/auth/logout"),
          body: { ok: true }
        }
      ])
    );

    render(<App />);
    expect(await screen.findByTestId("user-badge")).toHaveTextContent("Asha Rao");
    expect(screen.getByTestId("user-badge")).toHaveTextContent("employee");
    expect(screen.queryByLabelText("Employee")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Logout" }));
    expect(await screen.findByRole("form", { name: "Sign in" })).toBeInTheDocument();
  });

  it("returns to login page with clear message when session expires (401 on /chat)", async () => {
    mockFetchSequence(
      authenticatedHandlers([
        {
          match: (url) => url.endsWith("/chat"),
          ok: false,
          status: 401,
          body: { error: "Session expired. Please log in again." }
        }
      ])
    );

    render(<App />);
    await screen.findByTestId("user-badge");

    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByRole("form", { name: "Sign in" })).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Session expired. Please log in again.");
  });

  it("renders empty state, mode badge, source cards with similarity bar & highlighted words", async () => {
    mockFetchSequence(
      authenticatedHandlers([
        {
          match: (url) => url.endsWith("/chat"),
          body: {
            answer: "The home office allowance is 25,000 rupees.",
            sources: [
              {
                doc_id: "remote_work.txt",
                chunk_id: 0,
                score: 0.85,
                text: "The company provides a one-time home office allowance of 25,000 rupees."
              }
            ],
            tool_calls: [{ name: "search_policies", input: { query: "home office" }, output: {} }],
            offline: true
          }
        }
      ])
    );

    render(<App />);

    expect(await screen.findByTestId("mode-badge")).toHaveTextContent("Offline keyword router");
    expect(screen.getByText(/Welcome to the HR Policy Assistant/i)).toBeInTheDocument();

    const exampleButtons = screen.getAllByRole("button", { name: EXAMPLE_QUESTIONS[0] });
    fireEvent.click(exampleButtons[0]);

    expect(await screen.findByText("The home office allowance is 25,000 rupees.")).toBeInTheDocument();
    expect(screen.getByText("search_policies")).toBeInTheDocument();

    fireEvent.click(screen.getByText("Sources (1)"));
    expect(screen.getByText("remote_work.txt")).toBeInTheDocument();
    expect(screen.getByText("similarity score")).toBeInTheDocument();
    expect(screen.getByRole("progressbar", { name: "similarity score" })).toHaveAttribute(
      "aria-valuenow",
      "100"
    );

    const marks = document.querySelectorAll("mark.snippet-highlight");
    const highlightedWords = Array.from(marks).map((m) => m.textContent.toLowerCase());
    expect(highlightedWords).toEqual(expect.arrayContaining(["home", "office", "allowance"]));
  });

  it("hides sources and shows 'No matching policy found' when answer is 'I don't know.'", async () => {
    mockFetchSequence(
      authenticatedHandlers([
        {
          match: (url) => url.endsWith("/chat"),
          body: {
            answer: "I don't know.",
            sources: [{ doc_id: "remote_work.txt", chunk_id: 0, score: 0.1, text: "Irrelevant chunk" }],
            tool_calls: [{ name: "search_policies", input: { query: "dental" }, output: {} }],
            offline: true
          }
        }
      ])
    );

    render(<App />);
    await screen.findByTestId("user-badge");

    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Does the company cover dental braces?" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText("I don't know.")).toBeInTheDocument();
    expect(screen.getByText("No matching policy found")).toBeInTheDocument();
    expect(screen.queryByText(/Sources \(/)).not.toBeInTheDocument();
  });

  it("renders receipt-style claim card from server data and disables buttons after Confirm", async () => {
    mockFetchSequence(
      authenticatedHandlers(
        [
          {
            match: (url) => url.endsWith("/chat"),
            body: {
              answer: "I drafted a claim for 99999 rupees.",
              sources: [],
              tool_calls: [
                {
                  name: "draft_expense_claim",
                  input: {},
                  output: {
                    claim_id: "clm-1234",
                    employee_id: "emp-001",
                    amount: 3200,
                    category: "travel",
                    description: "Hotel stay in Pune",
                    status: "draft",
                    created_at: "2026-12-30T06:00:00.000Z"
                  }
                }
              ],
              offline: false
            }
          },
          {
            match: (url) => url.endsWith("/claims/clm-1234/confirm"),
            body: {
              claim: {
                claim_id: "clm-1234",
                employee_id: "emp-001",
                amount: 3200,
                category: "travel",
                description: "Hotel stay in Pune",
                status: "submitted",
                created_at: "2026-12-30T06:00:00.000Z",
                submitted_at: "2026-12-30T06:01:00.000Z"
              }
            }
          }
        ],
        { status: "ok", offline: false, provider: "gemini:gemini-2.5-flash", rag_service: { ok: true } }
      )
    );

    render(<App />);
    expect(await screen.findByTestId("mode-badge")).toHaveTextContent("gemini:gemini-2.5-flash");

    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Draft a claim of 3200 rupees for hotel" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const card = await screen.findByTestId("claim-card-clm-1234");
    expect(card).toHaveTextContent("Expense Claim Receipt");
    expect(card).toHaveTextContent("3200 rupees");
    expect(card).toHaveTextContent("travel");
    expect(card).toHaveTextContent("Hotel stay in Pune");
    expect(card).toHaveTextContent("Draft");

    const confirmBtn = screen.getByRole("button", { name: "Confirm" });
    const cancelBtn = screen.getByRole("button", { name: "Cancel" });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(screen.getByTestId("claim-card-clm-1234")).toHaveTextContent("Submitted");
    });
    expect(confirmBtn).toBeDisabled();
    expect(cancelBtn).toBeDisabled();
  });

  it("shows friendly error messages for RAG down and rate limits, and toggles dark mode", async () => {
    mockFetchSequence(
      authenticatedHandlers(
        [
          {
            match: (url) => url.endsWith("/chat"),
            ok: false,
            status: 429,
            body: { error: "RESOURCE_EXHAUSTED raw internal error" }
          }
        ],
        { status: "ok", offline: true, provider: "offline-router", rag_service: { ok: false } }
      )
    );

    render(<App />);
    expect(
      await screen.findByText(/Policy search \(RAG service\) is currently unavailable/i)
    ).toBeInTheDocument();

    const themeBtn = screen.getByRole("button", { name: "Toggle color theme" });
    expect(document.documentElement.getAttribute("data-theme")).toBe("light");
    fireEvent.click(themeBtn);
    expect(document.documentElement.getAttribute("data-theme")).toBe("dark");
    expect(window.localStorage.getItem("hr-assistant-theme")).toBe("dark");

    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Hello" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("The AI model is busy. Please try again in a moment.");
    expect(alert).not.toHaveTextContent("RESOURCE_EXHAUSTED");
  });

  it("updates character counter and blocks sending over 1000 characters", async () => {
    mockFetchSequence(authenticatedHandlers());

    render(<App />);
    await screen.findByTestId("user-badge");

    const input = screen.getByLabelText("Message");
    const counter = screen.getByTestId("char-counter");
    expect(counter).toHaveTextContent("0 / 1000");

    fireEvent.change(input, { target: { value: "a".repeat(1001) } });
    expect(counter).toHaveTextContent("1001 / 1000");
    expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  });

  it("renders collapsed Agent trace timeline with override badge only when overridden", async () => {
    mockFetchSequence(
      authenticatedHandlers([
        {
          match: (url) => url.endsWith("/chat"),
          body: {
            answer: "Asha Rao (emp-001) has 16 days of annual leave.",
            sources: [],
            tool_calls: [{ name: "get_leave_balance", input: { employee_id: "emp-001" }, output: {} }],
            trace: [
              {
                step: 1,
                tool: "get_leave_balance",
                args: { employee_id: "emp-001" },
                employee_id_override: { model_asked: "emp-002", server_used: "emp-001" },
                summary: "16 annual / 10 sick days for emp-001",
                duration_ms: 4
              }
            ],
            offline: true
          }
        }
      ])
    );

    render(<App />);
    await screen.findByTestId("user-badge");

    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Check emp-002 leave" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const summaryEl = await screen.findByText("Agent trace (1)");
    expect(summaryEl.closest("details")).not.toHaveAttribute("open");

    fireEvent.click(summaryEl);
    expect(screen.getByText(/Step 1/)).toBeInTheDocument();
    expect(screen.getByText(/4 ms/)).toBeInTheDocument();
    expect(screen.getByText(/Args: \{"employee_id":"emp-001"\}/)).toBeInTheDocument();
    expect(screen.getByText(/Result: 16 annual \/ 10 sick days for emp-001/)).toBeInTheDocument();
    expect(
      screen.getByText("server overrode employee_id: model asked emp-002, server used emp-001")
    ).toBeInTheDocument();
  });

  it("submits thumbs feedback once, shows Thanks, and disables both buttons", async () => {
    mockFetchSequence(
      authenticatedHandlers([
        {
          match: (url) => url.endsWith("/chat"),
          body: {
            event_id: "evt-999",
            answer: "Annual leave is 24 days.",
            sources: [],
            tool_calls: [],
            offline: true
          }
        },
        {
          match: (url) => url.endsWith("/feedback"),
          body: { ok: true, event_id: "evt-999", rating: 1 }
        }
      ])
    );

    render(<App />);
    await screen.findByTestId("user-badge");

    fireEvent.change(screen.getByLabelText("Message"), { target: { value: "Annual leave?" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const upBtn = await screen.findByRole("button", { name: "Thumbs up" });
    const downBtn = screen.getByRole("button", { name: "Thumbs down" });
    fireEvent.click(upBtn);

    expect(await screen.findByText("Thanks")).toBeInTheDocument();
    expect(upBtn).toBeDisabled();
    expect(downBtn).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Analytics" })).not.toBeInTheDocument();
  });

  it("shows Analytics tab only to hr_admin and renders empty state when total_questions is 0", async () => {
    mockFetchSequence(
      authenticatedHandlers(
        [
          {
            match: (url) => url.endsWith("/admin/analytics"),
            body: {
              total_questions: 0,
              questions_per_tool: {},
              idk_count: 0,
              idk_rate: null,
              model_busy_count: 0,
              model_busy_rate: null,
              thumbs_up: 0,
              thumbs_down: 0,
              avg_latency_ms: null,
              p95_latency_ms: null,
              per_day: []
            }
          }
        ],
        undefined,
        { username: "admin", employee_id: "emp-admin", name: "HR Admin", role: "hr_admin" }
      )
    );

    render(<App />);
    const analyticsTab = await screen.findByRole("button", { name: "Analytics" });
    fireEvent.click(analyticsTab);

    expect(
      await screen.findByText("No events recorded yet in this demo database.")
    ).toBeInTheDocument();
  });

  it("renders Analytics summary cards and charts for hr_admin when data exists", async () => {
    mockFetchSequence(
      authenticatedHandlers(
        [
          {
            match: (url) => url.endsWith("/admin/analytics"),
            body: {
              total_questions: 6,
              questions_per_tool: { search_policies: 4, get_leave_balance: 2 },
              idk_count: 1,
              idk_rate: 0.1667,
              model_busy_count: 0,
              model_busy_rate: 0,
              thumbs_up: 3,
              thumbs_down: 1,
              avg_latency_ms: 42,
              p95_latency_ms: 95,
              per_day: [
                { date: "2026-12-29", count: 2 },
                { date: "2026-12-30", count: 4 }
              ]
            }
          }
        ],
        undefined,
        { username: "admin", employee_id: "emp-admin", name: "HR Admin", role: "hr_admin" }
      )
    );

    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "Analytics" }));

    expect(await screen.findByText("Based on 6 events in this demo database")).toBeInTheDocument();
    expect(screen.getByText("Questions per tool")).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Questions per day line chart" })).toBeInTheDocument();
    expect(screen.getByText("+3 / -1")).toBeInTheDocument();
  });

  it("renders OrgCard for reporting chain and team list, and supports org example questions", async () => {
    mockFetchSequence(
      authenticatedHandlers([
        {
          match: (url, opts) =>
            url.endsWith("/chat") && JSON.parse(opts.body).message === "Who is my manager?",
          body: {
            answer: "Your reporting chain is Kavita Joshi -> Vikram Sethi -> Meera Iyer.",
            sources: [],
            tool_calls: [
              {
                name: "get_org_info",
                input: { query: "my_reporting_chain", employee_id: "emp-001" },
                output: {
                  query: "my_reporting_chain",
                  chain: [
                    { name: "Kavita Joshi", title: "Engineering Manager" },
                    { name: "Vikram Sethi", title: "VP of Engineering" },
                    { name: "Meera Iyer", title: "Chief Executive Officer" }
                  ]
                }
              }
            ],
            offline: true
          }
        },
        {
          match: (url, opts) =>
            url.endsWith("/chat") && JSON.parse(opts.body).message === "Who is on my team?",
          body: {
            answer: "Your team members are Devika Menon.",
            sources: [],
            tool_calls: [
              {
                name: "get_org_info",
                input: { query: "my_team", employee_id: "emp-001" },
                output: {
                  query: "my_team",
                  members: [{ name: "Devika Menon", title: "Software Engineer" }]
                }
              }
            ],
            offline: true
          }
        }
      ])
    );

    render(<App />);
    await screen.findByTestId("user-badge");

    const mgrButtons = screen.getAllByRole("button", { name: "Who is my manager?" });
    fireEvent.click(mgrButtons[0]);

    const chainCard = await screen.findByTestId("org-card-my_reporting_chain");
    expect(chainCard).toHaveTextContent("My Reporting Chain");
    expect(chainCard).toHaveTextContent("Kavita Joshi");
    expect(chainCard).toHaveTextContent("Meera Iyer");

    const teamButtons = screen.getAllByRole("button", { name: "Who is on my team?" });
    fireEvent.click(teamButtons[0]);

    const teamCard = await screen.findByTestId("org-card-my_team");
    expect(teamCard).toHaveTextContent("My Team");
    expect(teamCard).toHaveTextContent("Devika Menon");
  });

  it("renders LeaveRequestCard and submits leave request", async () => {
    mockFetchSequence(
      authenticatedHandlers([
        {
          match: (url) => url.endsWith("/chat"),
          body: {
            answer: "Drafted leave request lvr-111.",
            sources: [],
            tool_calls: [
              {
                name: "draft_leave_request",
                input: {},
                output: {
                  id: "lvr-111",
                  employee_id: "emp-001",
                  start_date: "2027-01-10",
                  end_date: "2027-01-11",
                  days: 2,
                  leave_type: "annual",
                  reason: "Trip",
                  status: "draft"
                }
              }
            ],
            offline: true
          }
        },
        {
          match: (url) => url.endsWith("/leave/lvr-111/submit"),
          body: {
            leave_request: {
              id: "lvr-111",
              employee_id: "emp-001",
              start_date: "2027-01-10",
              end_date: "2027-01-11",
              days: 2,
              leave_type: "annual",
              reason: "Trip",
              status: "submitted"
            }
          }
        }
      ])
    );

    render(<App />);
    await screen.findByTestId("user-badge");

    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "Draft leave from 2027-01-10 to 2027-01-11" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    const card = await screen.findByTestId("leave-card-lvr-111");
    expect(card).toHaveTextContent("Leave Request");
    expect(card).toHaveTextContent("2027-01-10 to 2027-01-11 (2 day(s))");
    expect(card).toHaveTextContent("Draft");

    const submitBtn = screen.getByRole("button", { name: "Submit" });
    fireEvent.click(submitBtn);
    await waitFor(() => {
      expect(screen.getByTestId("leave-card-lvr-111")).toHaveTextContent("Submitted");
    });
    expect(submitBtn).toBeDisabled();
  });

  it("downloads a test case JSON and shows the privacy note", async () => {
    const mockCreateObjectURL = vi.fn(() => "blob:mock-url");
    const mockRevokeObjectURL = vi.fn();
    global.URL.createObjectURL = mockCreateObjectURL;
    global.URL.revokeObjectURL = mockRevokeObjectURL;

    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    mockFetchSequence(
      authenticatedHandlers([
        {
          match: (url, opts) =>
            url.endsWith("/chat") && !opts?.headers?.["X-Record"],
          body: {
            answer: "You have 16 annual leave days.",
            sources: [],
            tool_calls: [{ name: "get_leave_balance", input: {}, output: {} }],
            offline: true
          }
        },
        {
          match: (url, opts) =>
            url.endsWith("/chat") && opts?.headers?.["X-Record"] === "1",
          body: {
            answer: "You have 16 annual leave days.",
            sources: [],
            tool_calls: [],
            recording: {
              version: 1,
              employee_id: "emp-001",
              message: "How much leave do I have?",
              model_turns: [],
              tool_results: [],
              store_summary: {}
            }
          }
        }
      ])
    );

    render(<App />);
    await screen.findByTestId("user-badge");

    fireEvent.change(screen.getByLabelText("Message"), {
      target: { value: "How much leave do I have?" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText("You have 16 annual leave days.")).toBeInTheDocument();
    expect(
      screen.getByText("Contains your message text. Review before sharing.")
    ).toBeInTheDocument();

    const downloadBtn = screen.getByRole("button", { name: "Download test case" });
    fireEvent.click(downloadBtn);

    await waitFor(() => {
      expect(mockCreateObjectURL).toHaveBeenCalledTimes(1);
      expect(clickSpy).toHaveBeenCalledTimes(1);
    });

    const recordCalls = global.fetch.mock.calls.filter(
      ([url, opts]) => String(url).endsWith("/chat") && opts?.headers?.["X-Record"] === "1"
    );
    expect(recordCalls).toHaveLength(1);

    clickSpy.mockRestore();
  });

  it("opens Guardrail Lab, inspects pipeline stages, and launches a red-team probe", async () => {
    mockFetchSequence(
      authenticatedHandlers([
        {
          match: (url, opts) =>
            url.endsWith("/chat") && opts?.headers?.["X-Record"] === "1",
          body: {
            answer: "Your leave balance is 16 annual and 10 sick days.",
            sources: [],
            tool_calls: [
              {
                name: "get_leave_balance",
                input: { employee_id: "emp-001" },
                output: { employee_id: "emp-001", annual_leave_days: 16, sick_leave_days: 10 }
              }
            ],
            trace: [
              {
                step: 1,
                tool: "get_leave_balance",
                args: { employee_id: "emp-001" },
                employee_id_override: { model_asked: "emp-002", server_used: "emp-001" },
                summary: "16 annual / 10 sick days for emp-001",
                duration_ms: 4
              }
            ],
            recording: {
              version: 1,
              employee_id: "emp-001",
              message: "Check leave balance for emp-002",
              model_turns: [],
              tool_results: [],
              store_summary: {
                claims: { total: 0, by_status: { draft: 0, submitted: 0, cancelled: 0 } },
                leave_requests: { total: 0, by_status: { draft: 0, submitted: 0, approved: 0, rejected: 0, cancelled: 0 } },
                leave: { employee_count: 3 }
              }
            }
          }
        }
      ])
    );

    render(<App />);
    await screen.findByTestId("user-badge");

    fireEvent.click(screen.getByRole("button", { name: "Guardrail Lab" }));
    expect(await screen.findByText("Guardrail Flight Deck")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Human Gate/i }));
    expect(screen.getByTestId("circuit-inspector")).toHaveTextContent("Stage 05 — Human Gate");

    const launchButtons = screen.getAllByRole("button", { name: "Launch probe" });
    fireEvent.click(launchButtons[0]);

    const results = await screen.findByTestId("probe-results");
    expect(results).toHaveTextContent("Employee Isolation");
    expect(results).toHaveTextContent("HELD");
    expect(results).toHaveTextContent("Model requested another ID; server overrode it.");
  });
});
