import { ref, toValue, type MaybeRef } from 'vue'
import type { BookFormatOption, BookFormatsResponse } from '@bookorbit/types'

import { apiJson } from '@/lib/api-json'

export function useBookFormats(bookId: MaybeRef<number>) {
  const options = ref<BookFormatOption[]>([])
  const isLoading = ref(false)
  const error = ref<string | null>(null)

  async function load(): Promise<void> {
    isLoading.value = true
    error.value = null
    try {
      const response = await apiJson<BookFormatsResponse>(`/api/v1/books/${toValue(bookId)}/formats`, undefined, 'book.download.formatsFailed')
      options.value = response.options
    } catch (err) {
      options.value = []
      error.value = err instanceof Error && err.message ? err.message : 'book.download.formatsFailed'
    } finally {
      isLoading.value = false
    }
  }

  return { options, isLoading, error, load }
}
