import { describe, expect, it } from 'vitest'
import {
	CONTROL_ALL,
	GetConfigFields,
	GetListenerChoices,
	LISTENER_AUTO,
	NormalizeControlOnly,
	ResolveSpeaker,
} from '../config.js'

describe('ResolveSpeaker', () => {
	it('uses the speaker picked from the discovered devices, on the control port rather than the discovered one', () => {
		expect(ResolveSpeaker({ bonjour_host: '192.168.1.5:1443' })).toEqual({ host: '192.168.1.5', port: 1400 })
	})

	it('accepts a discovered address without a port', () => {
		expect(ResolveSpeaker({ bonjour_host: '192.168.1.5' })).toEqual({ host: '192.168.1.5', port: 1400 })
	})

	it('handles IPv6 addresses with and without a port', () => {
		expect(ResolveSpeaker({ bonjour_host: '[fe80::1]:1443' })?.host).toBe('fe80::1')
		expect(ResolveSpeaker({ bonjour_host: 'fe80::1' })?.host).toBe('fe80::1')
	})

	it('falls back to the manual IP address', () => {
		expect(ResolveSpeaker({ bonjour_host: null, host: ' 10.0.0.9 ' })).toEqual({ host: '10.0.0.9', port: 1400 })
		expect(ResolveSpeaker({ bonjour_host: '', host: '10.0.0.9' })?.host).toBe('10.0.0.9')
	})

	it('prefers the discovered speaker over the manual address', () => {
		expect(ResolveSpeaker({ bonjour_host: '192.168.1.5:1443', host: '10.0.0.9' })?.host).toBe('192.168.1.5')
	})

	it('finds nothing when no speaker is configured', () => {
		expect(ResolveSpeaker({})).toBeUndefined()
		expect(ResolveSpeaker({ bonjour_host: '  ', host: '  ' })).toBeUndefined()
	})
})

describe('GetListenerChoices', () => {
	it('always offers automatic detection first', () => {
		expect(GetListenerChoices()[0]).toEqual({ id: LISTENER_AUTO, label: 'Automatic' })
	})
})

describe('GetConfigFields', () => {
	type DropdownField = { id: string; default: string; choices: { id: string; label: string }[] }
	const controlOnly = (speakers?: { id: string; label: string }[]): DropdownField =>
		GetConfigFields(speakers).find((f) => f.id === 'controlOnly') as unknown as DropdownField

	it('offers all speakers by default, so nothing changes until a speaker is chosen', () => {
		const field = controlOnly()
		expect(field.default).toBe(CONTROL_ALL)
		expect(field.choices).toEqual([{ id: CONTROL_ALL, label: 'All speakers' }])
	})

	it('lists the speakers which were found after "All speakers"', () => {
		const field = controlOnly([
			{ id: 'A', label: 'Kitchen' },
			{ id: 'B', label: 'Office' },
		])
		expect(field.choices.map((c) => c.id)).toEqual([CONTROL_ALL, 'A', 'B'])
	})

	it('has every field with a unique id', () => {
		const ids = GetConfigFields().map((f) => f.id)
		expect(new Set(ids).size).toBe(ids.length)
	})
})

describe('NormalizeControlOnly', () => {
	it.each([undefined, '', CONTROL_ALL])('means every speaker for %j', (value) => {
		expect(NormalizeControlOnly(value)).toBeUndefined()
	})

	it('keeps the speaker which was chosen', () => {
		expect(NormalizeControlOnly('RINCON_A')).toBe('RINCON_A')
	})
})
