import axios, {AxiosError, AxiosInstance, AxiosRequestConfig} from 'axios'

const TEMPLATE_GENERATION = 'dynamic'

interface BaseTemplateVersion {
  id: string
  template_id: string
  active: 0 | 1
  name: string
  generate_plain_content: boolean
  updated_at: string
  editor: 'code' | 'design'
  thumbnail_url: string
}

interface TemplateVersion extends BaseTemplateVersion {
  subject: string
  html_content: string
  plain_content: string
}

interface TemplateVersionParams {
  active: 0 | 1
  name: string
  html_content: string
  plain_content: string
  subject: string
}

export interface Template {
  id: string
  name: string
  generation: 'dynamic' | 'legacy'
  updated_at: string
  versions: BaseTemplateVersion[]
}

let client: AxiosInstance | null

const MAX_RETRIES = 4
let retryBaseDelayMs = 2000

// For tests
export const setRetryBaseDelay = (ms: number) => {
  retryBaseDelayMs = ms
}

type RetryConfig = AxiosRequestConfig & {retryCount?: number}
type DescribedError = AxiosError & {described?: boolean}

const sleep = async (ms: number) =>
  new Promise(resolve => setTimeout(resolve, ms))

export const setupClient = (apiKey: string): AxiosInstance => {
  client = axios.create({
    baseURL: 'https://api.sendgrid.com/v3',
    headers: {
      Authorization: `Bearer ${apiKey}`
    }
  })

  // Retry when SendGrid fails on its side (5xx), limits the rate (429) or the
  // connection breaks. Must be registered before the interceptor below.
  const instance = client
  instance.interceptors.response.use(undefined, async (error: AxiosError) => {
    const config = error.config as RetryConfig | undefined
    const status = error.response?.status
    const retryable = !status || status >= 500 || status === 429
    // A failed POST may still have created something. Retry only version
    // creation: an extra version is deleted by a later run, an extra template
    // with the same name is not.
    const idempotent =
      config?.method !== 'post' || (config.url || '').endsWith('/versions')

    if (!config || !retryable || !idempotent) {
      throw error
    }

    const retryCount = config.retryCount || 0
    if (retryCount >= MAX_RETRIES) {
      throw error
    }

    config.retryCount = retryCount + 1
    await sleep(retryBaseDelayMs * 2 ** retryCount)
    return instance.request(config)
  })

  // Include the request and SendGrid's error response in the error message
  client.interceptors.response.use(undefined, async (error: AxiosError) => {
    // A retried request has gone through this interceptor already
    if (error.response && !(error as DescribedError).described) {
      ;(error as DescribedError).described = true
      const {method = '', url = ''} = error.config
      error.message = `${
        error.message
      } (${method.toUpperCase()} ${url}): ${JSON.stringify(
        error.response.data
      )}`
    }

    throw error
  })

  return client
}

export const setClient = (clientInstance: AxiosInstance) => {
  client = clientInstance
}

const getClient = (): AxiosInstance | never => {
  if (!client) {
    throw new Error('SendGrid client unitinialized')
  }

  return client
}

export const fetchTemplates = async (): Promise<{templates: Template[]}> => {
  if (process.env.NODE_ENV === 'test') return {templates: []}

  const {data} = await getClient().get(`/templates`, {
    params: {generations: TEMPLATE_GENERATION}
  })

  return data
}

export const fetchTemplate = async (
  templateId: Template['id']
): Promise<Template> => {
  const {data} = await getClient().get(`/templates/${templateId}`)
  return data
}

export const createTemplate = async (name: string): Promise<Template> => {
  const {data} = await getClient().post(`/templates`, {
    name,
    generation: TEMPLATE_GENERATION
  })
  return data
}

export const updateTemplate = async (
  templateId: Template['id'],
  name: string
): Promise<Template> => {
  const {data} = await getClient().patch(`/templates/${templateId}`, {name})
  return data
}

export const deleteTemplate = async (templateId: Template['id']) => {
  return await getClient().delete(`/templates/${templateId}`)
}

export const createTemplateVersion = async (
  templateId: Template['id'],
  params: TemplateVersionParams
): Promise<TemplateVersion> => {
  const {data} = await getClient().post(
    `/templates/${templateId}/versions`,
    params
  )
  return data
}

export const activateTemplateVersion = async (
  templateId: Template['id'],
  versionId: TemplateVersion['id']
) => {
  const {
    data
  } = await getClient().patch(
    `/templates/${templateId}/versions/${versionId}`,
    {active: 1}
  )
  return data
}

export const deleteTemplateVersion = async (
  templateId: Template['id'],
  versionId: TemplateVersion['id']
) => {
  try {
    const {data} = await getClient().delete(
      `/templates/${templateId}/versions/${versionId}`
    )
    return data
  } catch (error) {
    // Already deleted, e.g. by a run that failed halfway or by a retry
    if ((error as AxiosError).response?.status === 404) {
      return null
    }
    throw error
  }
}
