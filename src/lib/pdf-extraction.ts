export type PdfReadErrorCode = "invalid" | "scanned" | "unreadable";

export class PdfReadError extends Error {
  constructor(
    readonly code: PdfReadErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "PdfReadError";
  }
}

export type ExtractedPdf = {
  fileName: string;
  pageCount: number;
  text: string;
};

export async function extractPdfText(file: File): Promise<ExtractedPdf> {
  if (!file.name.toLocaleLowerCase().endsWith(".pdf") || file.size === 0) {
    throw new PdfReadError("invalid", "Choose a valid PDF file to continue.");
  }

  const data = new Uint8Array(await file.arrayBuffer());
  const header = new TextDecoder("latin1").decode(data.subarray(0, 1024));
  if (!header.includes("%PDF-")) {
    throw new PdfReadError("invalid", "This file does not appear to be a valid PDF.");
  }

  const pdfWorkerUrl = await import("pdfjs-dist/build/pdf.worker.min.mjs?url").then(
    (worker) => worker.default,
  );
  const pdfjs = await import("pdfjs-dist");
  pdfjs.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;
  const loadingTask = pdfjs.getDocument({ data });

  try {
    const pdf = await loadingTask.promise;
    const pageTexts: string[] = [];

    for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
      const page = await pdf.getPage(pageNumber);
      const content = await page.getTextContent();
      const text = content.items
        .map((item) => ("str" in item ? item.str.trim() : ""))
        .filter((item) => item.length > 0)
        .join(" ");

      if (text.length > 0) pageTexts.push(text);
    }

    const text = pageTexts.join("\n\n").trim();
    if (text.length === 0) {
      throw new PdfReadError(
        "scanned",
        "This PDF has no selectable text. If it is a scan, try an OCR version.",
      );
    }

    return { fileName: file.name, pageCount: pdf.numPages, text };
  } catch (error) {
    if (error instanceof PdfReadError) throw error;
    throw new PdfReadError(
      "unreadable",
      "Suno could not read this PDF. Check that it opens normally, then try another copy.",
    );
  } finally {
    await loadingTask.destroy().catch(() => undefined);
  }
}