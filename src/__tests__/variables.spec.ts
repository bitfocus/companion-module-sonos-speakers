import { describe, expect, it, vi } from 'vitest'
import type { InstanceBase } from '@companion-module/base'
import { DeviceStateStore } from '../device-state.js'
import type { ModuleTypes } from '../types.js'
import { InitVariables, updateVariables } from '../variables.js'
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
