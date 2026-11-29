import { describe, expect, it, vi } from 'vitest'
import { ActionId } from '../action-ids.js'
import { fakeContext, fakeDevice, runAction, withMocks, type FakeDevice } from './helpers.js'

const resolved = (value?: unknown): ReturnType<typeof vi.fn> => vi.fn().mockResolvedValue(value)

function groupDevice(uuid: string, name: string) {
	return withMocks(fakeDevice(uuid, name), {
		AVTransportService: {
			SetAVTransportURI: resolved(),
			BecomeCoordinatorOfStandaloneGroup: resolved(),
			DelegateGroupCoordinationTo: resolved(),
		},
		GroupRenderingControlService: {
			SetGroupVolume: resolved(),
			GetGroupMute: resolved({ CurrentMute: false }),
			SetGroupMute: resolved(),
		},
		SetRelativeGroupVolume: resolved(),
	})
}

const joinUri = (uuid: string): unknown => ({ InstanceID: 0, CurrentURI: `x-rincon:${uuid}`, CurrentURIMetaData: '' })

describe('grouping actions', () => {
	describe('join group', () => {
		it('adds the speaker to the group of the target', async () => {
			const a = groupDevice('A', 'Kitchen')
			const b = groupDevice('B', 'Office')
			await runAction(fakeContext([a, b]), ActionId.JoinGroup, { device: 'B', target: 'A' })

			expect(b.AVTransportService.SetAVTransportURI).toHaveBeenCalledWith(joinUri('A'))
			expect(a.AVTransportService.SetAVTransportURI).not.toHaveBeenCalled()
		})

		it("joins the target's coordinator when the target is itself a group member", async () => {
			const coordinator = groupDevice('A', 'Kitchen')
			const member = groupDevice('B', 'Office')
			const joiner = groupDevice('C', 'Garage')
			member.Coordinator = coordinator

			await runAction(fakeContext([coordinator, member, joiner]), ActionId.JoinGroup, { device: 'C', target: 'B' })
			expect(joiner.AVTransportService.SetAVTransportURI).toHaveBeenCalledWith(joinUri('A'))
		})

		it('does nothing when the speaker already coordinates that group', async () => {
			const a = groupDevice('A', 'Kitchen')
			const b = groupDevice('B', 'Office')
			b.Coordinator = a
			await runAction(fakeContext([a, b]), ActionId.JoinGroup, { device: 'A', target: 'B' })
			expect(a.AVTransportService.SetAVTransportURI).not.toHaveBeenCalled()
		})

		it('reports a failure with a readable message', async () => {
			const a = groupDevice('A', 'Kitchen')
			const b = groupDevice('B', 'Office')
			b.AVTransportService.SetAVTransportURI.mockRejectedValue(new Error('refused'))
			await expect(runAction(fakeContext([a, b]), ActionId.JoinGroup, { device: 'B', target: 'A' })).rejects.toThrow(
				'Sonos: Join group failed: refused',
			)
		})
	})

	it('lets a speaker leave its group', async () => {
		const a = groupDevice('A', 'Kitchen')
		await runAction(fakeContext([a]), ActionId.Ungroup, { device: 'A' })
		expect(a.AVTransportService.BecomeCoordinatorOfStandaloneGroup).toHaveBeenCalledOnce()
	})

	describe('party mode', () => {
		const setup = (): FakeDevice[] => [
			groupDevice('A', 'Kitchen'),
			groupDevice('B', 'Office'),
			groupDevice('C', 'Garage'),
		]

		it('adds every other speaker to the chosen speaker', async () => {
			const [a, b, c] = setup() as ReturnType<typeof groupDevice>[]
			await runAction(fakeContext([a, b, c]), ActionId.PartyMode, { device: 'A' })

			expect(b.AVTransportService.SetAVTransportURI).toHaveBeenCalledWith(joinUri('A'))
			expect(c.AVTransportService.SetAVTransportURI).toHaveBeenCalledWith(joinUri('A'))
			expect(a.AVTransportService.SetAVTransportURI).not.toHaveBeenCalled()
		})

		it('still adds the others, and names the speakers which failed', async () => {
			const [a, b, c] = setup() as ReturnType<typeof groupDevice>[]
			b.AVTransportService.SetAVTransportURI.mockRejectedValue(new Error('refused'))

			await expect(runAction(fakeContext([a, b, c]), ActionId.PartyMode, { device: 'A' })).rejects.toThrow(
				'could not add Office',
			)
			expect(c.AVTransportService.SetAVTransportURI).toHaveBeenCalledWith(joinUri('A'))
		})
	})

	describe('transfer playback', () => {
		it('moves the group to the new speaker', async () => {
			const a = groupDevice('A', 'Kitchen')
			const b = groupDevice('B', 'Office')
			await runAction(fakeContext([a, b]), ActionId.TransferPlayback, { device: 'A', target: 'B' })

			expect(b.AVTransportService.SetAVTransportURI).toHaveBeenCalledWith(joinUri('A'))
			expect(a.AVTransportService.DelegateGroupCoordinationTo).toHaveBeenCalledWith({
				InstanceID: 0,
				NewCoordinator: 'B',
				RejoinGroup: false,
			})
		})

		it('does nothing when moving a speaker to itself', async () => {
			const a = groupDevice('A', 'Kitchen')
			await runAction(fakeContext([a]), ActionId.TransferPlayback, { device: 'A', target: 'A' })
			expect(a.AVTransportService.DelegateGroupCoordinationTo).not.toHaveBeenCalled()
		})
	})

	describe('group volume and mute', () => {
		it('sets the volume of the whole group through its coordinator', async () => {
			const coordinator = groupDevice('A', 'Kitchen')
			const member = groupDevice('B', 'Office')
			member.Coordinator = coordinator
			await runAction(fakeContext([coordinator, member]), ActionId.GroupVolume, { device: 'B', volume: 40 })

			expect(coordinator.GroupRenderingControlService.SetGroupVolume).toHaveBeenCalledWith({
				InstanceID: 0,
				DesiredVolume: 40,
			})
		})

		it('adjusts the volume of the whole group', async () => {
			const a = groupDevice('A', 'Kitchen')
			await runAction(fakeContext([a]), ActionId.GroupVolumeDelta, { device: 'A', delta: -5 })
			expect(a.SetRelativeGroupVolume).toHaveBeenCalledWith(-5)
		})

		describe('fades in progress', () => {
			/** A group of two speakers and a third on its own, with a record of which speakers had their fade cancelled */
			const setup = (): { ctx: ReturnType<typeof fakeContext>; cancelled: () => string[] } => {
				const coordinator = groupDevice('A', 'Kitchen')
				const member = groupDevice('B', 'Office')
				const alone = groupDevice('C', 'Garage')
				member.Coordinator = coordinator
				const ctx = fakeContext([coordinator, member, alone])
				const cancel = vi.spyOn(ctx.fader, 'cancel')
				return {
					ctx,
					cancelled: () => cancel.mock.calls.map(([device]) => (device as unknown as FakeDevice).Uuid).sort(),
				}
			}

			it('are stopped for every speaker in the group when the group volume is set', async () => {
				const { ctx, cancelled } = setup()
				await runAction(ctx, ActionId.GroupVolume, { device: 'B', volume: 30 })
				expect(cancelled()).toEqual(['A', 'B'])
			})

			it('are stopped for every speaker in the group when the group volume is adjusted', async () => {
				const { ctx, cancelled } = setup()
				await runAction(ctx, ActionId.GroupVolumeDelta, { device: 'A', delta: 5 })
				expect(cancelled()).toEqual(['A', 'B'])
			})

			it('are left alone for speakers in other groups', async () => {
				const { ctx, cancelled } = setup()
				await runAction(ctx, ActionId.GroupVolume, { device: 'C', volume: 30 })
				expect(cancelled()).toEqual(['C'])
			})
		})

		it('mutes and unmutes the group, and toggles from the current state', async () => {
			const a = groupDevice('A', 'Kitchen')
			const ctx = fakeContext([a])
			const service = a.GroupRenderingControlService

			await runAction(ctx, ActionId.GroupMute, { device: 'A', mode: 'on' })
			expect(service.SetGroupMute).toHaveBeenLastCalledWith({ InstanceID: 0, DesiredMute: true })

			service.GetGroupMute.mockResolvedValue({ CurrentMute: true })
			await runAction(ctx, ActionId.GroupMute, { device: 'A', mode: 'toggle' })
			expect(service.SetGroupMute).toHaveBeenLastCalledWith({ InstanceID: 0, DesiredMute: false })
		})
	})
})
