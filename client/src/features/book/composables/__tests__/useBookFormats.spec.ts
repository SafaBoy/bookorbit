import { ref } from 'vue'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BookFormatsResponse } from '@bookorbit/types'

const apiJsonMock = vi.hoisted(() => vi.fn<(input: RequestInfo | URL, init: RequestInit | undefined, fallbackKey: string) => Promise<unknown>>())

vi.mock('@/lib/api-json', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/api-json')>()),
  apiJson: apiJsonMock,
}))

import { useBookFormats } from '../useBookFormats'

const formats: BookFormatsResponse = {
  options: [
    { format: 'epub', fileId: 3, sizeBytes: 100, stored: true, convertible: false, lossy: false },
    { format: 'pdf', fileId: null, sizeBytes: null, stored: false, convertible: true, lossy: true },
  ],
}

describe('useBookFormats', () => {
  beforeEach(() => {
    apiJsonMock.mockReset()
  })

  it('loads the formats of the book it is bound to', async () => {
    apiJsonMock.mockResolvedValue(formats)

    const { options, isLoading, error, load } = useBookFormats(ref(5))
    await load()

    expect(apiJsonMock).toHaveBeenCalledWith('/api/v1/books/5/formats', undefined, 'book.download.formatsFailed')
    expect(options.value).toEqual(formats.options)
    expect(isLoading.value).toBe(false)
    expect(error.value).toBeNull()
  })

  it('records an API failure and leaves the options empty', async () => {
    apiJsonMock.mockRejectedValue(new Error('boom'))

    const { options, isLoading, error, load } = useBookFormats(ref(5))
    await load()

    expect(error.value).toBe('boom')
    expect(options.value).toEqual([])
    expect(isLoading.value).toBe(false)
  })
})
