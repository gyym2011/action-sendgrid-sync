import {AxiosAdapter, AxiosRequestConfig} from 'axios'
import {getNextVersion, getOutdatedVersions} from '../src/syncSendgrid'
import {
  Template,
  setupClient,
  setRetryBaseDelay,
  deleteTemplateVersion
} from '../src/sendgrid'

const version = (name: string, id: string, updated_at = '2026-01-01') => ({
  id,
  template_id: 'd-1',
  active: 0 as const,
  name,
  generate_plain_content: false,
  updated_at,
  editor: 'code' as const,
  thumbnail_url: ''
})

const template = (versions: ReturnType<typeof version>[]): Template => ({
  id: 'd-1',
  name: 'stg/test',
  generation: 'dynamic',
  updated_at: '2026-01-01',
  versions
})

describe('getNextVersion', () => {
  test('starts at v1', () => {
    expect(getNextVersion(undefined)).toBe('v1')
    expect(getNextVersion(template([]))).toBe('v1')
  })

  test('counts past v10', () => {
    expect(getNextVersion(template([version('v9', 'a')]))).toBe('v10')
    expect(
      getNextVersion(template([version('v10', 'b'), version('v9', 'a')]))
    ).toBe('v11')
    expect(
      getNextVersion(template([version('v99', 'a'), version('v100', 'b')]))
    ).toBe('v101')
  })

  test('ignores names that are not vN', () => {
    expect(getNextVersion(template([version('draft', 'a')]))).toBe('v1')
  })
})

describe('getOutdatedVersions', () => {
  test('keeps the newest versions, by number', () => {
    const outdated = getOutdatedVersions(
      template([version('v10', 'b'), version('v9', 'a')]),
      2
    )
    expect(outdated.map(v => v.id)).toEqual(['a'])
  })

  test('returns each duplicate once, by id', () => {
    const outdated = getOutdatedVersions(
      template([
        version('v10', 'c', '2026-01-03'),
        version('v10', 'b', '2026-01-02'),
        version('v9', 'a')
      ]),
      2
    )
    expect(outdated.map(v => v.id)).toEqual(['a', 'b'])
  })

  test('deletes nothing while under the limit', () => {
    expect(getOutdatedVersions(template([version('v1', 'a')]), 2)).toEqual([])
    expect(getOutdatedVersions(template([]), 2)).toEqual([])
  })
})

describe('client', () => {
  const setup = (statuses: number[]) => {
    const requests: AxiosRequestConfig[] = []
    const adapter: AxiosAdapter = async config => {
      requests.push(config)
      const status = statuses[requests.length - 1] ?? 200
      const response = {data: {}, status, statusText: '', headers: {}, config}
      if (status >= 400) {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const error: any = new Error(
          `Request failed with status code ${status}`
        )
        error.config = config
        error.response = response
        throw error
      }
      return response
    }
    const client = setupClient('key')
    client.defaults.adapter = adapter
    return requests
  }

  beforeAll(() => {
    setRetryBaseDelay(0)
  })

  const run = async <T>(promise: Promise<T>) => promise

  test('retries a 502, then succeeds', async () => {
    const requests = setup([502, 502])
    await run(deleteTemplateVersion('d-1', 'a'))
    expect(requests).toHaveLength(3)
  })

  test('treats an already deleted version as deleted', async () => {
    const requests = setup([404])
    await expect(run(deleteTemplateVersion('d-1', 'a'))).resolves.toBeNull()
    expect(requests).toHaveLength(1)
  })

  test('gives up after 4 retries, with the request in the message', async () => {
    const requests = setup([502, 502, 502, 502, 502])
    await expect(run(deleteTemplateVersion('d-1', 'a'))).rejects.toThrow(
      'Request failed with status code 502 (DELETE /templates/d-1/versions/a): {}'
    )
    expect(requests).toHaveLength(5)
  })

  test('does not retry a 400', async () => {
    const requests = setup([400])
    await expect(run(deleteTemplateVersion('d-1', 'a'))).rejects.toThrow('400')
    expect(requests).toHaveLength(1)
  })
})
