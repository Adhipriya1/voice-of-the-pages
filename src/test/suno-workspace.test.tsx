import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  ask: vi.fn(),
  extractPdf: vi.fn(),
}));

vi.mock("@tanstack/react-start", () => ({
  useServerFn: () => mocks.ask,
}));

vi.mock("@/lib/document-assistant.functions", () => ({
  askDocumentQuestion: vi.fn(),
}));

vi.mock("@/lib/pdf-extraction", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/pdf-extraction")>();
  return { ...actual, extractPdfText: mocks.extractPdf };
});

import { SunoWorkspace } from "@/components/SunoWorkspace";

const speech = {
  cancel: vi.fn(),
  pause: vi.fn(),
  resume: vi.fn(),
  speak: vi.fn(),
  getVoices: vi.fn(() => []),
};

class TestUtterance {
  lang = "";
  voice: unknown = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(readonly text: string) {}
}

class TestRecognition {
  static instances: TestRecognition[] = [];
  lang = "";
  interimResults = false;
  continuous = false;
  onresult: ((event: { results: { isFinal: boolean; 0: { transcript: string } }[] }) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn(() => this.onerror?.({ error: "aborted" }));
  constructor() {
    TestRecognition.instances.push(this);
  }
}

function currentRecognition() {
  const recognition = TestRecognition.instances.at(-1);
  if (!recognition) throw new Error("Voice recognition has not started");
  return recognition;
}

async function uploadPdf(fileName = "guide.pdf") {
  const file = new File(["%PDF-1.4 test"], fileName, { type: "application/pdf" });
  const input = screen.getByLabelText("Choose a PDF file");
  Object.defineProperty(input, "files", {
    configurable: true,
    value: { 0: file, length: 1, item: (index: number) => (index === 0 ? file : null) },
  });
  fireEvent.change(input);
  await screen.findByText(fileName);
}

function ask(question: string) {
  fireEvent.change(screen.getByLabelText("Ask a question about your PDF"), {
    target: { value: question },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send question" }));
}

describe("Suno workspace reliability", () => {
  beforeEach(() => {
    TestRecognition.instances = [];
    Object.defineProperty(window, "SpeechRecognition", { configurable: true, value: TestRecognition });
    mocks.ask.mockReset();
    mocks.extractPdf.mockReset();
    mocks.extractPdf.mockImplementation(async (file: File) => ({
      fileName: file.name,
      pageCount: 1,
      text: "The community garden opens at 7 AM. The blue toolbox contains six irrigation timers.",
    }));
    for (const mock of Object.values(speech)) mock.mockClear();
    Object.defineProperty(window, "speechSynthesis", { configurable: true, value: speech });
    Object.defineProperty(window, "SpeechSynthesisUtterance", {
      configurable: true,
      value: TestUtterance,
    });
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: vi.fn(),
    });
  });

  it("resumes a paused answer without restarting it", async () => {
    mocks.ask.mockResolvedValue({ answer: "The garden opens at 7 AM." });
    render(<SunoWorkspace />);
    await uploadPdf();
    ask("When does the garden open?");
    await screen.findByText("The garden opens at 7 AM.");

    fireEvent.click(screen.getByRole("button", { name: "Play answer aloud" }));
    fireEvent.click(screen.getByRole("button", { name: "Pause answer" }));
    const resume = screen.getByRole("button", { name: "Resume answer" });
    expect(resume).toBeEnabled();
    fireEvent.click(resume);

    expect(speech.resume).toHaveBeenCalledTimes(1);
    expect(speech.speak).toHaveBeenCalledTimes(1);
  });

  it("does not restore an answer after its PDF is removed", async () => {
    let resolveAnswer: (value: { answer: string }) => void = () => { throw new Error("Request not started"); };
    mocks.ask.mockImplementation(
      () =>
        new Promise<{ answer: string }>((resolve) => {
          resolveAnswer = resolve;
        }),
    );
    render(<SunoWorkspace />);
    await uploadPdf();
    ask("How many timers are there?");
    await screen.findByRole("status", { name: "Suno is thinking" });

    fireEvent.click(screen.getByRole("button", { name: "Remove PDF" }));
    expect(screen.getByText("Drop a PDF here")).toBeInTheDocument();
    await act(async () => {
      resolveAnswer({ answer: "The blue toolbox contains six irrigation timers." });
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(
        screen.queryByText("The blue toolbox contains six irrigation timers."),
      ).not.toBeInTheDocument();
    });
    expect(screen.queryByRole("status", { name: "Suno is thinking" })).not.toBeInTheDocument();
  });

  it("does not restore an answer after its PDF is replaced", async () => {
    let resolveAnswer: (value: { answer: string }) => void = () => { throw new Error("Request not started"); };
    mocks.ask.mockImplementation(
      () =>
        new Promise<{ answer: string }>((resolve) => {
          resolveAnswer = resolve;
        }),
    );
    render(<SunoWorkspace />);
    await uploadPdf();
    ask("How many timers are there?");
    await screen.findByRole("status", { name: "Suno is thinking" });

    await uploadPdf("replacement.pdf");
    await act(async () => {
      resolveAnswer({ answer: "The blue toolbox contains six irrigation timers." });
      await Promise.resolve();
    });

    expect(screen.getByText("replacement.pdf")).toBeInTheDocument();
    expect(
      screen.queryByText("The blue toolbox contains six irrigation timers."),
    ).not.toBeInTheDocument();
  });

  it("does not duplicate a question when retrying after a failed request", async () => {
    const question = "When does the garden open?";
    mocks.ask
      .mockResolvedValueOnce({ error: "unavailable" })
      .mockResolvedValueOnce({ answer: "The garden opens at 7 AM." });
    render(<SunoWorkspace />);
    await uploadPdf();
    ask(question);
    await screen.findByText(/Your question is ready to try again/);
    expect(screen.getByLabelText("Ask a question about your PDF")).toHaveValue(question);
    const conversation = document.querySelector(".suno-scrollbar");
    expect(conversation).not.toBeNull();
    expect(within(conversation as HTMLElement).queryByText(question)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Send question" }));
    await screen.findByText("The garden opens at 7 AM.");
    expect(screen.getAllByText(question)).toHaveLength(1);
  });

  it("requires a PDF before sending a question", async () => {
    render(<SunoWorkspace />);
    ask("What does the document say?");

    expect(
      await screen.findByText("Upload a PDF first so Suno can answer from its contents."),
    ).toBeInTheDocument();
    expect(mocks.ask).not.toHaveBeenCalled();
  });

  it("stops intentionally without reporting an aborted recording as a failure", () => {
    render(<SunoWorkspace />);
    fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
    const recognition = currentRecognition();
    fireEvent.click(screen.getByRole("button", { name: "Stop recording" }));
    expect(recognition.stop).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Start voice input" })).toBeEnabled();
  });

  it.each(["no-speech", "network", "not-allowed", "service-not-allowed", "audio-capture", "language-not-supported"])(
    "can retry after %s without losing the question or accepting stale events",
    (error) => {
      render(<SunoWorkspace />);
      fireEvent.change(screen.getByLabelText("Ask a question about your PDF"), { target: { value: "My question" } });
      fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
      const old = currentRecognition();
      act(() => old.onerror?.({ error }));
      expect(screen.getByLabelText("Ask a question about your PDF")).toHaveValue("My question");
      fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
      expect(currentRecognition()).not.toBe(old);
      expect(currentRecognition().start).toHaveBeenCalledTimes(1);
      act(() => {
        old.onend?.();
        old.onerror?.({ error: "network" });
        old.onresult?.({ results: [{ isFinal: true, 0: { transcript: "stale words" } }] });
      });
      expect(screen.getByRole("button", { name: "Stop recording" })).toBeEnabled();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(screen.getByLabelText("Ask a question about your PDF")).toHaveValue("My question");
      act(() => currentRecognition().onresult?.({ results: [{ isFinal: true, 0: { transcript: "new words" } }] }));
      expect(screen.getByLabelText("Ask a question about your PDF")).toHaveValue("My question new words");
    },
  );

  it("stops recording before sending so late speech cannot restore the sent draft", async () => {
    mocks.ask.mockResolvedValue({ answer: "The garden opens at 7 AM." });
    render(<SunoWorkspace />);
    await uploadPdf();
    fireEvent.click(screen.getByRole("button", { name: "Start voice input" }));
    const recognition = currentRecognition();
    act(() => recognition.onresult?.({ results: [{ isFinal: true, 0: { transcript: "When does the garden open?" } }] }));
    fireEvent.click(screen.getByRole("button", { name: "Send question" }));
    await screen.findByText("The garden opens at 7 AM.");
    act(() => recognition.onresult?.({ results: [{ isFinal: true, 0: { transcript: "late words" } }] }));
    expect(recognition.stop).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("Ask a question about your PDF")).toHaveValue("");
    expect(mocks.ask).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ question: "When does the garden open?" }) }));
  });
});
