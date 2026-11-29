import { describe, expect, it } from 'vitest'
import { ActionId, GetActionsList } from '../actions.js'
import { PROGRESS_VIEWS } from '../progress-view.js'
import { fakeContext, fakeDevice, runAction } from './helpers.js'

const kitchen = fakeDevice('A', 'Kitchen')
const office = fakeDevice('B', 'Office')

describe('Track time display action', () => {
	it('moves on to the next view of the speaker, and redraws the gauges', async () => {
		const ctx = fakeContext([kitchen, office])
		await runAction(ctx, ActionId.ProgressView, { device: 'A', mode: 'cycle' })

		expect(ctx.progressView.get('A')).toBe('elapsed')
		expect(ctx.redrawProgress).toHaveBeenCalledOnce()
	})

	it('goes through every view and back to the start', async () => {
		const ctx = fakeContext([kitchen])
		const seen: string[] = []
		for (let i = 0; i < PROGRESS_VIEWS.length; i++) {
			await runAction(ctx, ActionId.ProgressView, { device: 'A', mode: 'cycle' })
			seen.push(ctx.progressView.get('A'))
		}
		expect(seen).toEqual(['elapsed', 'duration', 'percent', 'remaining'])
	})

	it('can set a view instead', async () => {
		const ctx = fakeContext([kitchen])
		await runAction(ctx, ActionId.ProgressView, { device: 'A', mode: 'percent' })
		expect(ctx.progressView.get('A')).toBe('percent')
		expect(ctx.redrawProgress).toHaveBeenCalledOnce()
	})

	it('only changes the speaker which was chosen', async () => {
		const ctx = fakeContext([kitchen, office])
		await runAction(ctx, ActionId.ProgressView, { device: 'B', mode: 'cycle' })
		expect(ctx.progressView.get('B')).toBe('elapsed')
		expect(ctx.progressView.get('A')).toBe('remaining')
	})

	it('cycles when buttons made before there was a choice have no mode', async () => {
		const ctx = fakeContext([kitchen])
		await runAction(ctx, ActionId.ProgressView, { device: 'A' })
		expect(ctx.progressView.get('A')).toBe('elapsed')
	})

	it('does nothing for a speaker which no longer exists', async () => {
		const ctx = fakeContext([kitchen])
		await runAction(ctx, ActionId.ProgressView, { device: 'gone', mode: 'cycle' })
		expect(ctx.redrawProgress).not.toHaveBeenCalled()
	})

	it('rejects a view which does not exist', async () => {
		const ctx = fakeContext([kitchen])
		await expect(runAction(ctx, ActionId.ProgressView, { device: 'A', mode: 'sideways' })).rejects.toThrow(
			"Invalid option 'mode'",
		)
		expect(ctx.progressView.get('A')).toBe('remaining')
	})

	it('offers to cycle, which is the default, or to choose any of the views', () => {
		const definition = GetActionsList(fakeContext([kitchen]))[ActionId.ProgressView]
		const mode = definition?.options.find((option) => option.id === 'mode') as {
			default: string
			choices: { id: string }[]
		}

		expect(mode.default).toBe('cycle')
		expect(mode.choices.map((choice) => choice.id)).toEqual(['cycle', ...PROGRESS_VIEWS])
	})
})
