export class ConversionWorkerUnavailableError extends Error {
  constructor(message = 'The conversion worker is unavailable', options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ConversionWorkerUnavailableError';
  }
}

export class ConversionFailedError extends Error {
  constructor(message = 'The conversion failed') {
    super(message);
    this.name = 'ConversionFailedError';
  }
}

export class ConversionFormatNotSupportedError extends Error {
  constructor(message = 'This format conversion is not supported') {
    super(message);
    this.name = 'ConversionFormatNotSupportedError';
  }
}

export class ConversionSourceTooLargeError extends Error {
  constructor(message = 'The source file is too large to convert') {
    super(message);
    this.name = 'ConversionSourceTooLargeError';
  }
}

export class ConversionPathNotAllowedError extends Error {
  constructor(message = 'The conversion worker refused the file path') {
    super(message);
    this.name = 'ConversionPathNotAllowedError';
  }
}
