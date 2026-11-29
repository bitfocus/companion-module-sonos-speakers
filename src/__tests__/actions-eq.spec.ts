import { describe, expect, it, vi } from 'vitest'
import { ActionId } from '../action-ids.js'
import { fakeContext, fakeDevice, runAction, withMocks } from './helpers.js'

const resolved = (value?: unknown): ReturnType<typeof vi.fn> => vi.fn().mockResolvedValue(value)

function eqDevice() {
	return withMocks(fakeDevice('A', 'Beam'), {
		RenderingControlService: {
			GetVolume: resolved({ CurrentVolume: 50 }),
			SetBass: resolved(),
			SetTreble: resolved(),
			GetLoudness: resolved({ CurrentLoudness: false }),
			SetLoudness: resolved(),
			SetVolume: resolved(),
			GetEQ: resolved({ CurrentValue: 0 }),
			SetEQ: resolved(),
			RampToVolume: resolved(),
		},
		GetNightMode: resolved(false),
		SetNightMode: resolved(),
		GetSpeechEnhancement: resolved(false),
		SetSpeechEnhancement: resolved(),
	})
}

const run = async (
	device: ReturnType<typeof eqDevice>,
	id: ActionId,
	options: Record<string, unknown>,
): Promise<void> => runAction(fakeContext([device]), id, { device: 'A', ...options })

describe('EQ actions', () => {
	it('sets bass and treble', async () => {
		const device = eqDevice()
		await run(device, ActionId.Bass, { level: 4 })
		await run(device, ActionId.Treble, { level: -3 })

		expect(device.RenderingControlService.SetBass).toHaveBeenCalledWith({ InstanceID: 0, DesiredBass: 4 })
		expect(device.RenderingControlService.SetTreble).toHaveBeenCalledWith({ InstanceID: 0, DesiredTreble: -3 })
	})

	describe('loudness', () => {
		it('sets loudness without reading it', async () => {
			const device = eqDevice()
			await run(device, ActionId.Loudness, { mode: 'on' })
			expect(device.RenderingControlService.SetLoudness).toHaveBeenCalledWith({
				InstanceID: 0,
				Channel: 'Master',
				DesiredLoudness: true,
			})
			expect(device.RenderingControlService.GetLoudness).not.toHaveBeenCalled()
		})

		it('toggles from the current state', async () => {
			const device = eqDevice()
			device.RenderingControlService.GetLoudness.mockResolvedValue({ CurrentLoudness: true })
			await run(device, ActionId.Loudness, { mode: 'toggle' })
			expect(device.RenderingControlService.SetLoudness).toHaveBeenCalledWith(
				expect.objectContaining({ DesiredLoudness: false }),
			)
		})
	})

	describe('balance', () => {
		const volumes = async (balance: number): Promise<Record<string, number>> => {
			const device = eqDevice()
			await run(device, ActionId.Balance, { level: balance })
			return Object.fromEntries(
				device.RenderingControlService.SetVolume.mock.calls.map(([call]) => [call.Channel, call.DesiredVolume]),
			)
		}

		it('lowers the right side when balanced to the left', async () => {
			expect(await volumes(-30)).toEqual({ LF: 100, RF: 70 })
		})

		it('lowers the left side when balanced to the right', async () => {
			expect(await volumes(50)).toEqual({ LF: 50, RF: 100 })
		})

		it('keeps both sides at full volume when centred', async () => {
			expect(await volumes(0)).toEqual({ LF: 100, RF: 100 })
		})
	})

	describe('soundbar modes', () => {
		it('sets night mode and speech enhancement, toggling from the current state', async () => {
			const device = eqDevice()
			device.GetNightMode.mockResolvedValue(true)
			await run(device, ActionId.NightMode, { mode: 'toggle' })
			expect(device.SetNightMode).toHaveBeenCalledWith(false)

			await run(device, ActionId.SpeechEnhancement, { mode: 'on' })
			expect(device.SetSpeechEnhancement).toHaveBeenCalledWith(true)
			expect(device.GetSpeechEnhancement).not.toHaveBeenCalled()
		})
	})

	describe('subwoofer and surround', () => {
		const eq = (device: ReturnType<typeof eqDevice>): unknown[][] => device.RenderingControlService.SetEQ.mock.calls

		it.each([
			[ActionId.SubEnabled, 'SubEnable'],
			[ActionId.SurroundEnabled, 'SurroundEnable'],
		])('%s switches the %s setting on and off', async (id, eqType) => {
			const device = eqDevice()
			await run(device, id, { mode: 'on' })
			await run(device, id, { mode: 'off' })
			expect(eq(device)).toEqual([
				[{ InstanceID: 0, EQType: eqType, DesiredValue: 1 }],
				[{ InstanceID: 0, EQType: eqType, DesiredValue: 0 }],
			])
		})

		it('toggles a setting from its current value', async () => {
			const device = eqDevice()
			device.RenderingControlService.GetEQ.mockResolvedValue({ CurrentValue: 1 })
			await run(device, ActionId.SubEnabled, { mode: 'toggle' })
			expect(eq(device)).toEqual([[{ InstanceID: 0, EQType: 'SubEnable', DesiredValue: 0 }]])
		})

		it.each([
			[ActionId.SubGain, 'SubGain'],
			[ActionId.SurroundVolumeTv, 'SurroundLevel'],
			[ActionId.SurroundVolumeMusic, 'MusicSurroundLevel'],
		])('%s sets the %s level', async (id, eqType) => {
			const device = eqDevice()
			await run(device, id, { level: -7 })
			expect(eq(device)).toEqual([[{ InstanceID: 0, EQType: eqType, DesiredValue: -7 }]])
		})

		it('chooses full or ambient surround for music', async () => {
			const device = eqDevice()
			await run(device, ActionId.SurroundFullVolume, { mode: 'full' })
			await run(device, ActionId.SurroundFullVolume, { mode: 'ambient' })
			expect(eq(device).map(([call]) => (call as { DesiredValue: number }).DesiredValue)).toEqual([1, 0])
		})

		it('reports a failure with the name of the action', async () => {
			const device = eqDevice()
			device.RenderingControlService.SetEQ.mockRejectedValue(new Error('unsupported'))
			await expect(run(device, ActionId.SubGain, { level: 1 })).rejects.toThrow(
				'Sonos: Set subwoofer gain failed: unsupported',
			)
		})
	})

	it('stops a fade in progress on the speaker which is ramped, as the fade would overwrite the ramp', async () => {
		const device = eqDevice()
		const ctx = fakeContext([device])
		const cancel = vi.spyOn(ctx.fader, 'cancel')

		await runAction(ctx, ActionId.RampVolume, { device: 'A', volume: 10 })
		expect(cancel).toHaveBeenCalledOnce()
		expect((cancel.mock.calls[0][0] as unknown as { Uuid: string }).Uuid).toBe('A')
	})

	it("ramps the volume with the speaker's own sleep timer ramp", async () => {
		const device = eqDevice()
		await run(device, ActionId.RampVolume, { volume: 10 })
		expect(device.RenderingControlService.RampToVolume).toHaveBeenCalledWith({
			InstanceID: 0,
			Channel: 'Master',
			RampType: 'SLEEP_TIMER_RAMP_TYPE',
			DesiredVolume: 10,
			ResetVolumeAfter: false,
			ProgramURI: '',
		})
	})
})
