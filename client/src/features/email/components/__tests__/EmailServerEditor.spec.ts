import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'

import EmailServerEditor from '../EmailServerEditor.vue'
import { useEmailProviders, type EmailProvider } from '../../composables/useEmailProviders'

const apiMock = vi.hoisted(() => vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<unknown>>())
const toastMock = vi.hoisted(() => ({
  success: vi.fn<(message: string) => void>(),
  error: vi.fn<(message: string) => void>(),
  info: vi.fn<(message: string) => void>(),
}))

vi.mock('@/lib/api', () => ({ api: apiMock }))
vi.mock('vue-sonner', () => ({ toast: toastMock }))

function provider(overrides: Partial<EmailProvider> = {}): EmailProvider {
  return {
    id: 2,
    userId: 1,
    name: 'Local mail catcher',
    host: 'localhost',
    port: 1025,
    username: null,
    fromName: null,
    fromAddress: 'books@example.test',
    auth: false,
    ssl: false,
    startTls: false,
    tlsRejectUnauthorized: true,
    isDefault: false,
    isShared: false,
    isSystemProvider: false,
    providerType: 'smtp',
    apiDomain: null,
    apiRegion: null,
    hasPassword: false,
    createdAt: '2026-10-01T00:00:00.000Z',
    lastTestedAt: null,
    lastTestOk: null,
    lastTestError: null,
    ...overrides,
  }
}

/** The editor sheet teleports its content to the body, so queries go through the document. */
async function setSelect(id: string, value: string) {
  const select = document.body.querySelector<HTMLSelectElement>(`#${id}`)
  if (!select) throw new Error(`no #${id} in the sheet`)
  select.value = value
  select.dispatchEvent(new Event('change'))
  await flushPromises()
}

describe('EmailServerEditor', () => {
  afterEach(() => {
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
    useEmailProviders().providers.value = []
    apiMock.mockReset()
  })

  it('shows the api key, the catalog links and hides host for an api service', async () => {
    mount(EmailServerEditor, { props: { open: true, provider: null, isDefault: false, isSuperuser: false } })
    await flushPromises()

    await setSelect('email-server-kind', 'resend')

    expect(document.body.querySelector('#email-server-host')).toBeNull()
    expect(document.body.querySelector('#email-server-password')).not.toBeNull()
    expect(document.body.querySelector('a[href="https://resend.com/signup"]')?.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('asks before switching the service of a saved provider', async () => {
    const confirm = vi.fn<() => boolean>(() => false)
    vi.stubGlobal('confirm', confirm)
    mount(EmailServerEditor, { props: { open: true, provider: provider(), isDefault: false, isSuperuser: false } })
    await flushPromises()

    await setSelect('email-server-kind', 'brevo')

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('clears'))
  })

  it('keeps the row neutral when the service has no test probe', async () => {
    apiMock.mockResolvedValue({ ok: true, json: async () => ({ success: false, tested: false, error: 'no probe' }) })
    const { providers } = useEmailProviders()
    providers.value = [provider()]
    mount(EmailServerEditor, { props: { open: true, provider: provider(), isDefault: false, isSuperuser: false } })
    await flushPromises()

    const button = document.body.querySelector<HTMLButtonElement>('button[aria-label="Test connection"]')
    if (!button) throw new Error('no test button in the sheet')
    button.click()
    await flushPromises()

    expect(toastMock.info).toHaveBeenCalledWith(expect.stringContaining('not tested'))
    expect(providers.value[0]?.lastTestOk).toBeNull()
  })
})
