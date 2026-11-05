import { describe, expect, it } from 'vitest'
import { buildCreateInstanceLuau, buildSetPropertyLuau, toLuauValue } from '../electron/mcp/studio-client'

describe('Studio MCP generated Luau numeric arguments', () => {
  const injection = '0); game.Workspace:ClearAllChildren(); --'

  it('serializes legitimate Vector2 and Vector3 inputs', () => {
    expect(toLuauValue({ X: 1, Y: -2 })).toBe('Vector2.new(1, -2)')
    expect(toLuauValue({ X: 1.5, Y: 0, Z: 10 })).toBe('Vector3.new(1.5, 0, 10)')
  })

  it('serializes legitimate UDim and UDim2 values', () => {
    expect(toLuauValue({ scale: 0.5, offset: 20 })).toBe('UDim.new(0.5, 20)')
    expect(toLuauValue({ X: { Scale: 1, Offset: 2 }, Y: { Scale: 0, Offset: -4 } }))
      .toBe('UDim2.new(1, 2, 0, -4)')
  })

  it('serializes both normalized and byte-range Color3', () => {
    expect(toLuauValue({ R: 0.25, G: 0.5, B: 1 })).toBe('Color3.new(0.25, 0.5, 1)')
    expect(toLuauValue({ R: 255, G: 128, B: 0 })).toBe('Color3.fromRGB(255, 128, 0)')
  })

  it('rejects string payloads embedded in Vector3 components', () => {
    expect(() => toLuauValue({ X: injection, Y: 0, Z: 0 })).toThrow(TypeError)
  })

  it('rejects string payloads embedded in Vector2 components', () => {
    expect(() => toLuauValue({ X: 0, Y: injection })).toThrow(TypeError)
  })

  it('rejects string payloads embedded in UDim2 components', () => {
    expect(() => toLuauValue({ X: { Scale: injection, Offset: 0 }, Y: { Scale: 0, Offset: 0 } }))
      .toThrow(TypeError)
  })

  it('rejects string payloads embedded in UDim components', () => {
    expect(() => toLuauValue({ scale: 0, offset: injection })).toThrow(TypeError)
  })

  it('rejects nonnumeric Color3 values', () => {
    expect(() => toLuauValue({ R: injection, G: 0, B: 0 })).toThrow(TypeError)
    expect(() => toLuauValue({ R: Number.NaN, G: 0, B: 0 })).toThrow(TypeError)
  })

  it('rejects non-finite numbers rather than silently changing an edit to zero', () => {
    expect(() => toLuauValue(Number.POSITIVE_INFINITY)).toThrow(TypeError)
    expect(() => toLuauValue({ X: 0, Y: Number.NEGATIVE_INFINITY, Z: 0 })).toThrow(TypeError)
  })

  it('preserves ordinary escaped strings and nested table values', () => {
    expect(toLuauValue('a"b')).toBe('"a\\"b"')
    expect(toLuauValue({ Anchored: true, Count: 5 })).toBe('{ ["Anchored"] = true, ["Count"] = 5 }')
  })

  it('refuses unsafe create-instance property before generating executable Luau', () => {
    expect(() => buildCreateInstanceLuau('Workspace', 'Part', 'Test', {
      Size: { X: injection, Y: 1, Z: 1 },
    })).toThrow(TypeError)
  })

  it('refuses unsafe set-property input before generating executable Luau', () => {
    expect(() => buildSetPropertyLuau('Workspace.Part', 'Size', { X: 1, Y: 1, Z: injection }))
      .toThrow(TypeError)
  })
})
