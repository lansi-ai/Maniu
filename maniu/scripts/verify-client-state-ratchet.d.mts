export interface ClientStateRatchetFile {
  readonly path: string
  readonly text: string
}

export interface ClientStateRatchetOptions {
  readonly ceilings?: { readonly useEffect?: number; readonly useRef?: number }
}

export interface ClientStateRatchetResult {
  readonly ok: boolean
  readonly errors: readonly string[]
  readonly counts: { readonly useEffect: number; readonly useRef: number }
}

export declare const CEILINGS: { readonly useEffect: number; readonly useRef: number }
export declare const PENDING_STORE_WHITELIST: readonly string[]
export declare const SESSION_STORE_WHITELIST: readonly string[]

export declare function checkClientStateRatchet(
  files: Iterable<ClientStateRatchetFile>,
  options?: ClientStateRatchetOptions,
): ClientStateRatchetResult
