import { describe, expect, it, vi } from 'vitest'
import type { InstanceBase } from '@companion-module/base'
import { DeviceStateStore } from '../device-state.js'
import type { ModuleTypes } from '../types.js'
import { InitVariables, updateProgressVariables, updateVariables } from '../variables.js'
import { fakeDevice, fakeManager } from './helpers.js'

function fakeInstance() {
	const instance = { setVariableDefinitions: vi.fn(), setVariableValues: vi.fn() }
	return { instance, base: instance as unknown as InstanceBase<ModuleTypes> }
}

describe('variables', () => {
	const kitchen = fakeDevice('A', 'Kitchen', 50)
	const office = fakeDevice('B', 'Office', 20)
	office.Coordinator = kitchen
	office.IsCoordinator = false
	const manager = fakeManager([kitchen, office])

	describe('updateVariables', () => {
		it('sets values for every speaker', () => {
			const { instance, base } = fakeInstance()
			updateVariables(base, manager, new DeviceStateStore())

			const values = instance.setVariableValues.mock.calls[0][0] as Record<string, unknown>
			expect(values['device.A.name']).toBe('Kitchen')
			expect(values['device.B.name']).toBe('Office')
		})

		it('only sets values for the chosen speaker', () => {
			const { instance, base } = fakeInstance()
			updateVariables(base, manager, new DeviceStateStore(), 'B')

			const keys = Object.keys(instance.setVariableValues.mock.calls[0][0] as object)
			expect(keys.length).toBeGreaterThan(0)
			expect(keys.every((key) => key.startsWith('device.B.'))).toBe(true)
		})

		it('provides the volume as a number for expressions and as text for buttons', () => {
			const { instance, base } = fakeInstance()
			updateVariables(base, manager, new DeviceStateStore())

			const values = instance.setVariableValues.mock.calls[0][0] as Record<string, unknown>
			expect(values['device.A.volume']).toBe(50)
			expect(values['device.A.volume_text']).toBe('50%')
		})

		it('shows a dash for a volume which is not known yet', () => {
			const unknown = fakeDevice('C', 'Garage')
			unknown.Volume = undefined
			const { instance, base } = fakeInstance()
			updateVariables(base, fakeManager([unknown]), new DeviceStateStore())

			const values = instance.setVariableValues.mock.calls[0][0] as Record<string, unknown>
			expect(values['device.C.volume']).toBeUndefined()
			expect(values['device.C.volume_text']).toBe('-')
		})

		it('describes the group a speaker is in', () => {
			const { instance, base } = fakeInstance()
			updateVariables(base, manager, new DeviceStateStore())

			const values = instance.setVariableValues.mock.calls[0][0] as Record<string, unknown>
			expect(values['device.A.is_coordinator']).toBe(true)
			expect(values['device.B.is_coordinator']).toBe(false)
			expect(values['device.B.group_members']).toBe('Kitchen, Office')
		})
	})

	describe('InitVariables', () => {
		const definedFor = (only?: string): string[] => {
			const { instance, base } = fakeInstance()
			InitVariables(base, manager, new DeviceStateStore(), only)
			return Object.keys(instance.setVariableDefinitions.mock.calls[0][0] as object)
		}

		it('defines variables for every speaker', () => {
			const ids = definedFor()
			expect(ids).toContain('device.A.volume')
			expect(ids).toContain('device.B.volume')
		})

		it('only defines variables for the chosen speaker', () => {
			const ids = definedFor('A')
			expect(ids.length).toBeGreaterThan(0)
			expect(ids.every((id) => id.startsWith('device.A.'))).toBe(true)
		})

		it('gives every speaker the same set of variables', () => {
			const suffixes = (uuid: string): string[] =>
				definedFor()
					.filter((id) => id.startsWith(`device.${uuid}.`))
					.map((id) => id.slice(`device.${uuid}.`.length))
			expect(suffixes('A')).toEqual(suffixes('B'))
		})

		it('fills in the values straight away', () => {
			const { instance, base } = fakeInstance()
			InitVariables(base, manager, new DeviceStateStore(), 'A')
			expect(instance.setVariableValues).toHaveBeenCalledOnce()
		})
	})
})

describe('track progress variables', () => {
	const kitchen = fakeDevice('A', 'Kitchen')
	const office = fakeDevice('B', 'Office')
	const manager = fakeManager([kitchen, office])

	/** A store which knows where the track on the Kitchen speaker is. It is not playing, so the position stays put. */
	const stateAt = (position: number, duration: number): DeviceStateStore => {
		kitchen.CurrentTransportState = 'PAUSED_PLAYBACK'
		const state = new DeviceStateStore()
		state.setPosition('A', position, duration)
		return state
	}

	const valuesOf = (call: (base: InstanceBase<ModuleTypes>) => void): Record<string, unknown> => {
		const { instance, base } = fakeInstance()
		call(base)
		return instance.setVariableValues.mock.lastCall?.[0] as Record<string, unknown>
	}

	it('says where the track is, how long it is, how much is left, and how far through it is', () => {
		const values = valuesOf((base) => updateVariables(base, manager, stateAt(65, 240)))

		expect(values['device.A.position']).toBe('1:05')
		expect(values['device.A.duration']).toBe('4:00')
		expect(values['device.A.remaining']).toBe('-2:55')
		expect(values['device.A.progress']).toBe(27)
	})

	it('has nothing to say about a track with no length, such as a stream', () => {
		const values = valuesOf((base) => updateVariables(base, manager, stateAt(65, 0)))

		expect(values['device.A.position']).toBe('')
		expect(values['device.A.duration']).toBe('')
		expect(values['device.A.remaining']).toBe('')
		expect(values['device.A.progress']).toBeUndefined()
	})

	it('has nothing to say for a speaker whose position is not known', () => {
		const values = valuesOf((base) => updateVariables(base, manager, stateAt(65, 240)))
		expect(values['device.B.position']).toBe('')
		expect(values['device.B.progress']).toBeUndefined()
	})

	it('rounds the time left up and the position down, so they always add up to the length', () => {
		// 65.4 seconds in, of 240: position 1:05 and 174.6 seconds left, which is shown as 2:55
		const values = valuesOf((base) => updateVariables(base, manager, stateAt(65.4, 240)))
		expect(values['device.A.position']).toBe('1:05')
		expect(values['device.A.remaining']).toBe('-2:55')
	})

	it('shows a track which is finished as 100 with nothing left', () => {
		const values = valuesOf((base) => updateVariables(base, manager, stateAt(240, 240)))
		expect(values['device.A.progress']).toBe(100)
		expect(values['device.A.remaining']).toBe('0:00')
	})

	it('is defined for every speaker', () => {
		const { instance, base } = fakeInstance()
		InitVariables(base, manager, new DeviceStateStore())
		const ids = Object.keys(instance.setVariableDefinitions.mock.lastCall?.[0] as object)

		for (const uuid of ['A', 'B']) {
			for (const name of ['position', 'duration', 'remaining', 'progress'])
				expect(ids).toContain(`device.${uuid}.${name}`)
		}
	})

	describe('updateProgressVariables, which is what the timer uses every second', () => {
		it('sets only the variables which change as the track plays', () => {
			const values = valuesOf((base) => updateProgressVariables(base, manager, stateAt(65, 240)))

			expect(
				Object.keys(values)
					.filter((id) => id.startsWith('device.A.'))
					.sort(),
			).toEqual(['device.A.duration', 'device.A.position', 'device.A.progress', 'device.A.remaining'])
			expect(values['device.A.remaining']).toBe('-2:55')
		})

		it('can leave out the speakers which are not playing, as their progress does not move', () => {
			kitchen.CurrentTransportState = 'PLAYING'
			office.CurrentTransportState = 'PAUSED_PLAYBACK'
			const state = new DeviceStateStore()
			state.setPosition('A', 65, 240)
			state.setPosition('B', 65, 240)

			const values = valuesOf((base) => updateProgressVariables(base, manager, state, undefined, true))
			expect(Object.keys(values).every((id) => id.startsWith('device.A.'))).toBe(true)
			expect(Object.keys(values).length).toBeGreaterThan(0)
		})

		it('leaves out a speaker which is playing a track with no length', () => {
			kitchen.CurrentTransportState = 'PLAYING'
			const state = new DeviceStateStore()
			state.setPosition('A', 5, 0)

			const values = valuesOf((base) => updateProgressVariables(base, manager, state, undefined, true))
			expect(Object.keys(values)).toEqual([])
		})

		it('only sets them for the chosen speaker', () => {
			const values = valuesOf((base) => updateProgressVariables(base, manager, stateAt(65, 240), 'B'))
			expect(Object.keys(values).every((id) => id.startsWith('device.B.'))).toBe(true)
		})
	})
})
