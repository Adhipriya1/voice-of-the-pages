import { useServerFn } from "@tanstack/react-start";
import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
  type FormEvent,
} from "react";
import {
  ArrowUp,
  AudioLines,
  CheckCircle2,
  FileText,
  Languages,
  LoaderCircle,
  Mic,
  MicOff,
  Pause,
  Play,
  Plus,
  ShieldCheck,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  APP_LANGUAGES,
  getSpeechLanguage,
  isAppLanguage,
  type AppLanguage,
} from "@/lib/assistant-prompts";
import { extractPdfText, PdfReadError, type ExtractedPdf } from "@/lib/pdf-extraction";
import { askDocumentQuestion } from "@/lib/document-assistant.functions";

type ChatMessage = {
  id: string;
  role: "assistant" | "user";
  text: string;
};

type RecognitionResult = {
  isFinal: boolean;
  0?: { transcript?: string };
};

type RecognitionEvent = {
  results: ArrayLike<RecognitionResult>;
};

type RecognitionInstance = {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
};

type RecognitionConstructor = new () => RecognitionInstance;

type WindowWithRecognition = Window & {
  SpeechRecognition?: RecognitionConstructor;
  webkitSpeechRecognition?: RecognitionConstructor;
};

function getAiFailureMessage(error: string) {
  switch (error) {
    case "credits":
      return "Suno’s built-in AI is out of available credits. Check your AI credits before trying again.";
    case "configuration":
      return "Suno’s built-in AI is not ready for this project yet. Check the AI setup and try again.";
    case "rate_limit":
      return "Suno is receiving too many AI requests right now. Wait a moment and try again.";
    case "no_answer":
      return "Suno couldn’t get a usable answer from the document. Try asking in another way.";
    default:
      return "Suno couldn’t reach the built-in AI. Your question is ready to try again.";
  }
}

const STARTER_PROMPTS = [
  "Summarize this document",
  "What are the key points?",
  "Explain this in simple words",
];

function newId() {
  return globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.round(Math.random() * 1_000_000)}`;
}

export function SunoWorkspace() {
  const requestDocumentAnswer = useServerFn(askDocumentQuestion);
  const [language, setLanguage] = useState<AppLanguage>("en");
  const [document, setDocument] = useState<ExtractedPdf | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [isReadingPdf, setIsReadingPdf] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [chatError, setChatError] = useState<string | null>(null);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [activeSpeechId, setActiveSpeechId] = useState<string | null>(null);
  const [isSpeechPaused, setIsSpeechPaused] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recognitionRef = useRef<RecognitionInstance | null>(null);
  const conversationEndRef = useRef<HTMLDivElement>(null);
  const answerRequestRef = useRef(0);
  const pdfReadRequestRef = useRef(0);

  useEffect(() => {
    conversationEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages, isSending]);

  useEffect(
    () => () => {
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      recognition?.stop();
      if (typeof window !== "undefined" && "speechSynthesis" in window) {
        window.speechSynthesis.cancel();
      }
    },
    [],
  );

  async function loadPdf(file: File | null) {
    if (!file) return;
    stopListening();
    const readRequest = ++pdfReadRequestRef.current;
    answerRequestRef.current += 1;
    setIsSending(false);
    setIsReadingPdf(true);
    setFileError(null);
    setChatError(null);
    setDocument(null);
    setMessages([]);
    stopAnswer();

    try {
      const extracted = await extractPdfText(file);
      if (readRequest !== pdfReadRequestRef.current) return;
      setDocument(extracted);
    } catch (error) {
      if (readRequest !== pdfReadRequestRef.current) return;
      setFileError(
        error instanceof PdfReadError
          ? error.message
          : "Suno could not read this PDF. Please try another copy.",
      );
    } finally {
      if (readRequest === pdfReadRequestRef.current) {
        setIsReadingPdf(false);
        if (fileInputRef.current) fileInputRef.current.value = "";
      }
    }
  }

  function onFileInputChange(event: ChangeEvent<HTMLInputElement>) {
    void loadPdf(event.currentTarget.files?.item(0) ?? null);
  }

  function onDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setIsDragging(false);
    void loadPdf(event.dataTransfer.files.item(0));
  }

  function clearDocument() {
    stopListening();
    answerRequestRef.current += 1;
    pdfReadRequestRef.current += 1;
    setDocument(null);
    setMessages([]);
    setFileError(null);
    setChatError(null);
    setVoiceError(null);
    setDraft("");
    setIsReadingPdf(false);
    setIsSending(false);
    if (fileInputRef.current) fileInputRef.current.value = "";
    stopAnswer();
  }

  function clearConversation() {
    stopListening();
    setMessages([]);
    setChatError(null);
    setDraft("");
    stopAnswer();
  }

  function selectLanguage(value: string) {
    if (!isAppLanguage(value)) return;
    setLanguage(value);
    setVoiceError(null);
    stopListening();
  }

  function stopListening() {
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    recognition?.stop();
    setIsListening(false);
  }

  function startListening() {
    if (recognitionRef.current) {
      stopListening();
      return;
    }

    const speechWindow = window as WindowWithRecognition;
    const SpeechRecognitionApi = speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition;
    if (!SpeechRecognitionApi) {
      setVoiceError("Voice input is not available in this browser. You can type your question instead.");
      return;
    }

    const recognition = new SpeechRecognitionApi();
    const startingText = draft.trim();
    recognition.lang = getSpeechLanguage(language);
    recognition.interimResults = true;
    recognition.continuous = true;
    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return;
      let transcript = "";
      for (let index = 0; index < event.results.length; index += 1) {
        transcript += event.results[index]?.[0]?.transcript ?? "";
      }
      setDraft([startingText, transcript.trim()].filter(Boolean).join(" "));
    };
    recognition.onerror = (event) => {
      if (recognitionRef.current !== recognition) return;
      recognitionRef.current = null;
      setIsListening(false);
      switch (event.error) {
        case "aborted":
          // Cancellation is a normal end, not a microphone failure.
          return;
        case "no-speech":
          setVoiceError("No speech was detected. Tap the microphone and try speaking again.");
          return;
        case "not-allowed":
          setVoiceError("Microphone access was blocked. Allow it in your browser’s site settings, then try again. If you are using the embedded preview, open Suno in a new tab.");
          return;
        case "service-not-allowed":
          setVoiceError("Your browser blocked its speech-recognition service. Open Suno in a new tab in Chrome or Edge and try again.");
          return;
        case "audio-capture":
          setVoiceError("No microphone is available. Connect one and check your device’s microphone permissions, then try again.");
          return;
        case "network":
          setVoiceError("Your browser could not connect to its speech-recognition service. Check your internet connection and tap the microphone to retry. You can also try Chrome or Edge.");
          return;
        case "language-not-supported":
          setVoiceError("Your browser’s voice input does not support the selected language. Try another language or type your question.");
          return;
        default:
          setVoiceError("Voice input could not finish. Tap the microphone to retry, or type your question.");
      }
    };
    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      recognitionRef.current = null;
      setIsListening(false);
    };
    recognitionRef.current = recognition;
    setVoiceError(null);

    try {
      recognition.start();
      setIsListening(true);
    } catch {
      recognitionRef.current = null;
      setVoiceError("The microphone could not start. Check browser permissions and try again.");
      setIsListening(false);
    }
  }

  function playAnswer(message: ChatMessage) {
    if (!("speechSynthesis" in window)) {
      setVoiceError("Spoken answers are not available in this browser.");
      return;
    }

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(message.text);
    const languageTag = getSpeechLanguage(language);
    utterance.lang = languageTag;
    const matchingVoice = window.speechSynthesis
      .getVoices()
      .find((voice) => voice.lang.toLowerCase().startsWith(languageTag.slice(0, 2)));
    if (matchingVoice) utterance.voice = matchingVoice;
    utterance.onend = () => {
      setActiveSpeechId(null);
      setIsSpeechPaused(false);
    };
    utterance.onerror = () => {
      setActiveSpeechId(null);
      setIsSpeechPaused(false);
      setVoiceError("This answer could not be played aloud on this device.");
    };
    window.speechSynthesis.speak(utterance);
    setActiveSpeechId(message.id);
    setIsSpeechPaused(false);
    setVoiceError(null);
  }

  function pauseAnswer(message: ChatMessage) {
    if (activeSpeechId !== message.id || !("speechSynthesis" in window)) return;
    window.speechSynthesis.pause();
    setIsSpeechPaused(true);
  }

  function resumeAnswer(message: ChatMessage) {
    if (activeSpeechId !== message.id || !("speechSynthesis" in window)) return;
    window.speechSynthesis.resume();
    setIsSpeechPaused(false);
  }

  function stopAnswer() {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
    setActiveSpeechId(null);
    setIsSpeechPaused(false);
  }

  async function handleSend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const question = draft.trim();
    if (!question || isSending) return;
    if (!document) {
      setChatError("Upload a PDF first so Suno can answer from its contents.");
      return;
    }

    stopListening();
    const answerRequest = ++answerRequestRef.current;
    const userMessageId = newId();
    const history = messages.map(({ role, text }) => ({ role, text }));
    setMessages((current) => [
      ...current,
      { id: userMessageId, role: "user", text: question },
    ]);
    setDraft("");
    setChatError(null);
    setIsSending(true);

    try {
      const result = await requestDocumentAnswer({
        data: {
          documentText: document.text,
          question,
          language,
          history,
        },
      });

      if (answerRequest !== answerRequestRef.current) return;
      if ("error" in result) {
        setMessages((current) => current.filter((message) => message.id !== userMessageId));
        setDraft(question);
        setChatError(getAiFailureMessage(result.error));
        return;
      }

      setMessages((current) => [
        ...current,
        { id: newId(), role: "assistant", text: result.answer },
      ]);
    } catch {
      if (answerRequest !== answerRequestRef.current) return;
      setMessages((current) => current.filter((message) => message.id !== userMessageId));
      setDraft(question);
      setChatError(
        "Suno couldn’t reach the built-in AI. Your question is ready to try again.",
      );
    } finally {
      if (answerRequest === answerRequestRef.current) setIsSending(false);
    }
  }

  const topStatus = document ? "Document ready" : "A calmer way to read";

  return (
    <main className="min-h-dvh bg-background text-foreground">
      <header className="sticky top-0 z-30 border-b border-border bg-background/95 backdrop-blur">
        <div className="mx-auto flex min-h-20 max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6 lg:px-8">
          <div className="flex min-w-0 items-center gap-3">
            <div className="flex size-11 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground">
              <AudioLines aria-hidden="true" className="size-5" strokeWidth={2.2} />
            </div>
            <div className="min-w-0">
              <div className="flex items-baseline gap-2">
                <span className="font-display text-2xl font-semibold leading-none">Suno</span>
                <span className="hidden text-xs text-muted-foreground sm:inline">{topStatus}</span>
              </div>
              <p className="mt-1 truncate text-xs text-muted-foreground">Understand anything. Just ask.</p>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            <div className="flex items-center gap-2">
              <Languages className="hidden size-4 text-muted-foreground sm:block" aria-hidden="true" />
              <Select value={language} onValueChange={selectLanguage}>
                <SelectTrigger aria-label="Response language" className="h-10 w-[128px] bg-card sm:w-[158px]">
                  <SelectValue placeholder="Language" />
                </SelectTrigger>
                <SelectContent align="end">
                  {APP_LANGUAGES.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.value === "en" ? item.label : `${item.nativeLabel} · ${item.label}`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Clear conversation"
              title="Clear conversation"
              disabled={messages.length === 0 || isSending}
              onClick={clearConversation}
            >
              <Trash2 aria-hidden="true" />
            </Button>
          </div>
        </div>
      </header>

      <div className="mx-auto grid min-h-[calc(100dvh-80px)] max-w-7xl gap-5 px-4 py-5 sm:px-6 lg:grid-cols-[296px_minmax(0,1fr)] lg:gap-8 lg:px-8 lg:py-7">
        <aside className="flex flex-col gap-4">
          <section className="rounded-lg border border-border bg-card p-4 sm:p-5">
            <div className="mb-4 flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Your document</p>
                <h1 className="mt-1 text-lg font-semibold">Start with a PDF</h1>
              </div>
              {document ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-suno-mint px-2.5 py-1 text-xs font-medium text-accent-foreground">
                  <CheckCircle2 className="size-3.5" aria-hidden="true" /> Ready
                </span>
              ) : null}
            </div>

            <input
              ref={fileInputRef}
              className="sr-only"
              type="file"
              accept="application/pdf,.pdf"
              aria-label="Choose a PDF file"
              onChange={onFileInputChange}
            />

            {document ? (
              <div className="rounded-md border border-border bg-background p-3">
                <div className="flex items-start gap-3">
                  <div className="flex size-10 shrink-0 items-center justify-center rounded-md bg-suno-mint text-primary">
                    <FileText className="size-5" aria-hidden="true" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="break-words text-sm font-medium leading-5">{document.fileName}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {document.pageCount} {document.pageCount === 1 ? "page" : "pages"} · Text extracted
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label="Remove PDF"
                    title="Remove PDF"
                    className="-mr-1 -mt-1 size-8 shrink-0 text-muted-foreground hover:text-destructive"
                    onClick={clearDocument}
                  >
                    <X aria-hidden="true" />
                  </Button>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="mt-3 h-9 w-full justify-start bg-card text-sm"
                  disabled={isReadingPdf}
                  onClick={() => fileInputRef.current?.click()}
                >
                  <Plus aria-hidden="true" /> Add a different PDF
                </Button>
              </div>
            ) : (
              <div
                className={`rounded-md border border-dashed p-3 transition-colors sm:p-4 sm:text-center ${
                  isDragging ? "border-primary bg-suno-mint" : "border-border bg-background"
                }`}
                onDragEnter={(event) => {
                  event.preventDefault();
                  setIsDragging(true);
                }}
                onDragOver={(event) => event.preventDefault()}
                onDragLeave={(event) => {
                  if (event.currentTarget === event.target) setIsDragging(false);
                }}
                onDrop={onDrop}
              >
                <div className="flex min-h-14 items-center gap-3 text-left sm:min-h-0 sm:flex-col sm:text-center">
                  <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-secondary text-secondary-foreground sm:size-11">
                  {isReadingPdf ? (
                    <LoaderCircle className="size-5 animate-spin" aria-hidden="true" />
                  ) : (
                    <Upload className="size-5" aria-hidden="true" />
                  )}
                </div>
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">
                      {isReadingPdf ? "Reading your PDF…" : "Drop a PDF here"}
                    </p>
                    <p className="mt-1 hidden text-xs text-muted-foreground sm:block">or choose a file from your device</p>
                  </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="h-9 shrink-0 bg-card px-3 sm:mt-4 sm:h-10 sm:w-full"
                  disabled={isReadingPdf}
                  onClick={() => fileInputRef.current?.click()}
                >
                  {isReadingPdf ? "Reading…" : "Choose PDF"}
                </Button>
                </div>
                <p className="mt-2 hidden text-xs text-muted-foreground sm:block">PDF files only</p>
              </div>
            )}

            {fileError ? (
              <div role="alert" className="mt-3 rounded-md border border-destructive/25 bg-destructive/5 p-3 text-sm text-destructive">
                {fileError}
              </div>
            ) : null}

            <div className="mt-3 flex items-start gap-2 border-t border-border pt-3 text-xs leading-5 text-muted-foreground sm:mt-4 sm:pt-4">
              <ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
              <p className="sm:hidden">Your PDF stays on this device.</p>
              <p className="hidden sm:block">Your PDF stays in this browser. Only its extracted text is sent when you ask a question.</p>
            </div>
          </section>

          <section className="hidden items-start gap-3 px-1 py-1 text-sm text-muted-foreground sm:flex">
            <Sparkles className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden="true" />
            <p>Ask for a summary, key points, or a simple explanation in your language.</p>
          </section>
        </aside>

        <section className="flex min-h-[480px] flex-col overflow-hidden sm:min-h-[540px] lg:min-h-0" aria-label="Document conversation">
          <div className="flex items-center justify-between gap-3 border-b border-border pb-4">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Suno conversation</p>
              <h2 className="mt-1 text-lg font-semibold">Ask your document</h2>
            </div>
            <span className="hidden items-center gap-2 rounded-full bg-secondary px-3 py-1.5 text-xs text-secondary-foreground sm:inline-flex">
              <span className={`size-2 rounded-full ${document ? "bg-primary" : "bg-suno-sun"}`} />
              {document ? "Ready for questions" : "Waiting for a PDF"}
            </span>
          </div>

          <div className="suno-scrollbar flex-1 space-y-5 overflow-y-auto py-5 sm:py-7" aria-live="polite">
            {messages.length === 0 ? (
              <div className="mx-auto flex min-h-[220px] max-w-xl flex-col items-center justify-center px-4 py-7 text-center sm:min-h-[300px] sm:py-10">
                <div className="flex size-14 items-center justify-center rounded-full bg-suno-mint text-primary">
                  <AudioLines className="size-6" aria-hidden="true" />
                </div>
                <p className="mt-5 text-sm font-medium text-primary">Hello, I’m Suno</p>
                <h3 className="mt-2 font-display text-3xl font-semibold leading-tight sm:text-4xl">
                  Understand anything. Just ask.
                </h3>
                <p className="mt-3 max-w-md text-sm leading-6 text-muted-foreground">
                  Bring a PDF into the conversation and ask what matters to you. You can speak or type.
                </p>
                {document ? (
                  <div className="mt-6 flex flex-wrap justify-center gap-2">
                    {STARTER_PROMPTS.map((prompt) => (
                      <Button
                        key={prompt}
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-auto min-h-9 whitespace-normal bg-card text-left"
                        onClick={() => {
                          setDraft(prompt);
                          setChatError(null);
                        }}
                      >
                        {prompt}
                      </Button>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : (
              messages.map((message) => (
                <MessageBubble
                  key={message.id}
                  message={message}
                  activeSpeechId={activeSpeechId}
                  isSpeechPaused={isSpeechPaused}
                  onPlay={() => playAnswer(message)}
                  onPause={() => pauseAnswer(message)}
                  onResume={() => resumeAnswer(message)}
                  onStop={stopAnswer}
                />
              ))
            )}

            {isSending ? (
              <div className="flex items-center gap-3" role="status" aria-label="Suno is thinking">
                <div className="flex size-9 items-center justify-center rounded-full bg-suno-mint text-primary">
                  <AudioLines className="size-4" aria-hidden="true" />
                </div>
                <div className="rounded-lg border border-border bg-card px-4 py-3 text-sm text-muted-foreground">
                  Reading the document…
                </div>
              </div>
            ) : null}
            <div ref={conversationEndRef} />
          </div>

          <div className="border-t border-border pt-4 sm:pt-5">
            {chatError ? (
              <div role="alert" className="mb-3 flex items-start justify-between gap-3 rounded-md border border-suno-sun/60 bg-suno-sun/20 px-3 py-2.5 text-sm text-foreground">
                <p>{chatError}</p>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="-mr-2 -mt-1 size-7 shrink-0"
                  aria-label="Dismiss message"
                  onClick={() => setChatError(null)}
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
            ) : null}
            {voiceError ? (
              <div role="alert" className="mb-3 flex items-start justify-between gap-3 rounded-md border border-border bg-secondary px-3 py-2.5 text-sm text-secondary-foreground">
                <p>{voiceError}</p>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="-mr-2 -mt-1 size-7 shrink-0"
                  aria-label="Dismiss voice message"
                  onClick={() => setVoiceError(null)}
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
            ) : null}

            <form onSubmit={handleSend} className="flex items-end gap-3">
              <div className="relative shrink-0">
                {isListening ? (
                  <span className="suno-listening-ring pointer-events-none absolute inset-0 rounded-full" aria-hidden="true" />
                ) : null}
                <Button
                  type="button"
                  size="icon"
                  aria-label={isListening ? "Stop recording" : "Start voice input"}
                  title={isListening ? "Stop recording" : "Start voice input"}
                  aria-pressed={isListening}
                  disabled={isSending}
                  className={`relative size-14 rounded-full shadow-sm sm:size-16 ${isListening ? "bg-destructive text-destructive-foreground hover:bg-destructive/90" : ""}`}
                  onClick={startListening}
                >
                  {isListening ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" className="size-6" />}
                </Button>
              </div>

              <div className="min-w-0 flex-1">
                <label htmlFor="question-input" className="sr-only">
                  Ask a question about your PDF
                </label>
                <Textarea
                  id="question-input"
                  value={draft}
                  onChange={(event) => setDraft(event.currentTarget.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }
                  }}
                  placeholder={isListening ? "Listening… edit your words here" : "Ask about your PDF…"}
                  rows={2}
                  disabled={isSending}
                  className="min-h-[58px] resize-none rounded-md border-border bg-card px-3 py-3 text-sm leading-5 shadow-none focus-visible:ring-primary"
                />
                <p className="mt-1.5 px-1 text-xs text-muted-foreground">
                  {isListening ? "Listening · Your words appear here as you speak" : "Your question stays editable before sending"}
                </p>
              </div>

              <Button
                type="submit"
                size="icon"
                aria-label="Send question"
                title="Send question"
                disabled={!draft.trim() || isSending}
                className="mb-6 size-11 shrink-0 rounded-full sm:mb-7"
              >
                <ArrowUp aria-hidden="true" className="size-5" />
              </Button>
            </form>
          </div>
        </section>
      </div>
    </main>
  );
}

function MessageBubble({
  message,
  activeSpeechId,
  isSpeechPaused,
  onPlay,
  onPause,
  onResume,
  onStop,
}: {
  message: ChatMessage;
  activeSpeechId: string | null;
  isSpeechPaused: boolean;
  onPlay: () => void;
  onPause: () => void;
  onResume: () => void;
  onStop: () => void;
}) {
  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[88%] rounded-2xl rounded-br-sm bg-primary px-4 py-3 text-sm leading-6 text-primary-foreground sm:max-w-[76%] sm:px-5">
          <p className="whitespace-pre-wrap break-words">{message.text}</p>
        </div>
      </div>
    );
  }

  const isActive = activeSpeechId === message.id;

  return (
    <div className="flex items-start gap-3">
      <div className="mt-1 flex size-9 shrink-0 items-center justify-center rounded-full bg-suno-mint text-primary">
        <AudioLines className="size-4" aria-hidden="true" />
      </div>
      <div className="min-w-0 max-w-[88%] rounded-2xl rounded-bl-sm border border-border bg-card px-4 py-3 sm:max-w-[76%] sm:px-5">
        <p className="whitespace-pre-wrap break-words text-sm leading-6">{message.text}</p>
        <div className="mt-2 flex flex-wrap items-center gap-1 border-t border-border pt-2">
          <Button type="button" variant="ghost" size="sm" className="h-8 px-2 text-xs" aria-label="Play answer aloud" title="Play answer aloud" onClick={onPlay}>
            <Play aria-hidden="true" /> Play
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 px-2 text-xs"
            aria-label={isActive && isSpeechPaused ? "Resume answer" : "Pause answer"}
            title={isActive && isSpeechPaused ? "Resume answer" : "Pause answer"}
            disabled={!isActive}
            onClick={isActive && isSpeechPaused ? onResume : onPause}
          >
            <Pause aria-hidden="true" /> {isActive && isSpeechPaused ? "Resume" : "Pause"}
          </Button>
          <Button type="button" variant="ghost" size="sm" className="h-8 px-2 text-xs" aria-label="Stop spoken answer" title="Stop spoken answer" disabled={!isActive} onClick={onStop}>
            <Square aria-hidden="true" /> Stop
          </Button>
          <Volume2 className="ml-1 size-4 text-muted-foreground" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}