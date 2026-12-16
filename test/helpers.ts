import { vi } from 'vitest'
import type { PluginLogger } from '../src/types.js'

export function createMockLogger(): PluginLogger {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }
}
