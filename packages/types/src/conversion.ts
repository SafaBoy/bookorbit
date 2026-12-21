export const CONVERSION_TARGET_FORMATS = ["epub", "pdf", "mobi", "azw3", "fb2", "kepub"] as const;

export type ConversionTargetFormat = (typeof CONVERSION_TARGET_FORMATS)[number];

export const CONVERSION_SOURCE_TARGETS: Record<string, readonly ConversionTargetFormat[]> = {
  epub: ["pdf", "mobi", "azw3", "fb2", "kepub"],
  pdf: ["epub"],
  mobi: ["epub"],
  azw3: ["epub"],
  fb2: ["epub"],
};

export function isConversionTargetFormat(value: string): value is ConversionTargetFormat {
  return (CONVERSION_TARGET_FORMATS as readonly string[]).includes(value);
}

export function conversionTargetsFor(sourceFormat: string | null | undefined): ConversionTargetFormat[] {
  if (!sourceFormat) {
    return [];
  }
  return [...(CONVERSION_SOURCE_TARGETS[sourceFormat.toLowerCase()] ?? [])];
}

export interface BookFormatOption {
  format: string;
  fileId: number | null;
  sizeBytes: number | null;
  stored: boolean;
  convertible: boolean;
  lossy: boolean;
}

export interface BookFormatsResponse {
  options: BookFormatOption[];
}

export interface ConversionJobStatusResponse {
  id: number;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  targetFormat: ConversionTargetFormat;
  error: string | null;
}
