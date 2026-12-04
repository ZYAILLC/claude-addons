import { expect, test } from 'claude-code/testing'
import type { On } from 'claude-code'

const NOW = Date.parse('2026-11-14T08:00:00Z')

const BAND = {
  plugin: 'zy-quota',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 4,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 4 },
    view: {},
  },
} as const

// Stands in for the engine: 2% of the 5-hour window used, none of the 7-day one, signed out.
const BOTH = [
  { kind: 'five_hour', percentUsed: 2, resetsAt: '2026-11-14T12:21:00Z' },
  { kind: 'seven_day', percentUsed: 0 },
]

// A plan with a 7-day limit and no 5-hour one: 5% used, resetting in 3 days and 2 hours.
const WEEK_ONLY = [{ kind: 'seven_day', percentUsed: 5, resetsAt: '2026-11-17T10:00:00Z' }]

const engine = (on: On, rateLimits: object[] = BOTH) => {
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.usage', () => ({ value: { rateLimits } as never }))
  on('clock.now', () => ({ value: NOW }))
  on('clock.every', () => ({ value: undefined }))
  on('session.authorize', () => ({ value: null }))
  on('command.register', () => ({ value: { command: 'zy-quota' } }))
  on('ui.open', () => ({ value: { isPlaced: true, requestId: 'zy-quota' } }))
}

const start = { cwd: '/', surface: 'terminal', isInteractive: true } as const

test('the band reads what is left, the same on every surface', async ($, on) => {
  engine(on)
  await $.session.start(start)

  for (const surface of ['terminal', 'vscode', 'mobile'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    const row = await ui.find({ type: 'Text' })
    expect(row?.text).toBe('5H 98% · 7D 100% · EXP --')
    await ui.unmount()
  }
})

test('desktop draws the ring with the countdown', async ($, on) => {
  engine(on)
  await $.session.start({ ...start, surface: 'desktop' })

  const ui = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const ring = await ui.find({ type: 'Svg' })
  expect(ring?.props.alt).toBe('5H 98% · 7D 100% · EXP --')
  // 08:00 to 12:21 UTC: 4 hours 21 minutes until the 5-hour window resets.
  expect(String(ring?.props.source)).toContain('>4:21</text>')
  await ui.unmount()
})

test('a survey keeps the band to the engine', async ($, on) => {
  engine(on)
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
  await $.session.start(start)

  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true }, surface: 'terminal' })
  expect((await ui.find({ type: 'Text' }))?.text).toBe('engine')
  await ui.unmount()
})

const PANE = (placement: 'dock' | 'inline' | 'widget') =>
  ({
    plugin: 'zy-quota',
    component: 'Pane',
    requestId: 'zy-quota',
    props: { title: 'Quota', isFocused: false, bodyColumns: 60, placement, scroll: { offset: 0, bodyRows: 20 }, view: {} },
  }) as const

test('/zy-quota opens the pane, with the large gauge and a refresh button', async ($, on) => {
  engine(on)
  await $.session.start({ ...start, surface: 'desktop' })

  const said = await $.command.run({
    command: 'zy-quota',
    args: '',
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  })
  expect(said.text).toBe('Quota pane opened.')

  const ui = await $.ui.mount({ ...PANE('dock'), surface: 'desktop' })
  const big = await ui.find({ type: 'Svg' })
  expect(big?.props.width).toBe(300)
  expect(String(big?.props.source)).toContain('resets in 4h 21m')
  expect((await ui.find({ type: 'Button' }))?.key).toBe('refresh')
  await ui.unmount()
})

test('minimized to a widget, the pane shows the small gauge alone', async ($, on) => {
  engine(on)
  await $.session.start({ ...start, surface: 'desktop' })

  const ui = await $.ui.mount({ ...PANE('widget'), surface: 'desktop' })
  expect((await ui.find({ type: 'Svg' }))?.props.alt).toBe('5H 98% · 7D 100% · EXP --')
  expect(await ui.find({ type: 'Button' })).toBeUndefined()
  await ui.unmount()
})

test('the terminal pane reads as text rows', async ($, on) => {
  engine(on)
  await $.session.start(start)

  const ui = await $.ui.mount({ ...PANE('dock'), surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^5H/ }))?.text).toBe('5H  98% left · resets in 4h 21m · ' + new Date('2026-11-14T12:21:00Z').toTimeString().slice(0, 5))
  await ui.unmount()
})

test('with no 5-hour limit, the 5H figure and ring are left out', async ($, on) => {
  engine(on, WEEK_ONLY)
  await $.session.start({ ...start, surface: 'desktop' })

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const ring = await band.find({ type: 'Svg' })
  const source = String(ring?.props.source)
  expect(ring?.props.alt).toBe('7D 95% · EXP --')
  expect(source).not.toContain('5H')
  // One track: the 7-day ring alone, with the days until it resets in the middle.
  expect(source.match(/class="track"/g)?.length).toBe(1)
  expect(source).toContain('>3d</text>')
  await band.unmount()

  const pane = await $.ui.mount({ ...PANE('dock'), surface: 'desktop' })
  const big = String((await pane.find({ type: 'Svg' }))?.props.source)
  expect(big).toContain('7D RESET')
  expect(big).not.toContain('>5H<')
  await pane.unmount()

  const text = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await text.find({ type: 'Text' }))?.text).toBe('7D 95% · EXP --')
  await text.unmount()
})

test('before any reading, both figures wait as --', async ($, on) => {
  engine(on, [])
  await $.session.start(start)

  const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
  expect((await ui.find({ type: 'Text' }))?.text).toBe('5H -- · 7D -- · EXP --')
  await ui.unmount()
})

// NOW is 14 November: the 30th is still ahead this month, the 10th has gone by.
for (const [renewal, shown, why] of [
  ['30', 'NOV 30', 'a day of the month still ahead is this month'],
  ['10', 'DEC 10', 'a day of the month gone by is next month'],
  ['31', 'NOV 30', 'a day the month lacks is its last day'],
  ['2027-01-05', 'JAN 5', 'a whole date stands as written'],
  [' 30 ', 'NOV 30', 'spaces around it are dropped'],
] as const) {
  test(`a renewal date set in the options is the one shown: ${why}`, { options: { renewal } }, async ($, on) => {
    engine(on)
    await $.session.start(start)

    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    expect((await ui.find({ type: 'Text' }))?.text).toBe(`5H 98% · 7D 100% · EXP ${shown}`)
    await ui.unmount()
  })
}

for (const renewal of ['soon', '0', '32', '2026-02-30', '2026-13-01']) {
  test(`a renewal option that is no date (${renewal}) leaves the date worked out from the profile`, { options: { renewal } }, async ($, on) => {
    engine(on)
    await $.session.start(start)

    const ui = await $.ui.mount({ ...BAND, surface: 'terminal' })
    // Signed out here, so there is no profile to work a date out from.
    expect((await ui.find({ type: 'Text' }))?.text).toBe('5H 98% · 7D 100% · EXP --')
    await ui.unmount()
  })
}

test('the pane and the desktop ring show the date set in the options too', { options: { renewal: '30' } }, async ($, on) => {
  engine(on)
  await $.session.start({ ...start, surface: 'desktop' })

  const band = await $.ui.mount({ ...BAND, surface: 'desktop' })
  const ring = await band.find({ type: 'Svg' })
  expect(ring?.props.alt).toBe('5H 98% · 7D 100% · EXP NOV 30')
  expect(String(ring?.props.source)).toContain('>NOV 30</tspan>')
  await band.unmount()

  const pane = await $.ui.mount({ ...PANE('dock'), surface: 'desktop' })
  expect(String((await pane.find({ type: 'Svg' }))?.props.source)).toContain('>NOV 30</tspan>')
  await pane.unmount()
})

const run = (args: string) =>
  ({ command: 'zy-quota', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } }) as const

test('/zy-quota exp saves the renewal date in the options', async ($, on) => {
  engine(on)
  const saved: unknown[] = []
  on('config.set', (_, e) => {
    saved.push([e.key, e.value])
    return { value: e.value }
  })
  await $.session.start(start)

  expect((await $.command.run(run('exp 30'))).text).toBe('EXP set to NOV 30.')
  expect((await $.command.run(run('exp 2027-01-05'))).text).toBe('EXP set to JAN 5.')
  expect((await $.command.run(run('exp auto'))).text).toBe('EXP is the estimate again.')
  expect(saved).toEqual([
    ['zy-quota.renewal', '30'],
    ['zy-quota.renewal', '2027-01-05'],
    ['zy-quota.renewal', ''],
  ])
})

test('/zy-quota exp refuses what is no date, and saves nothing', async ($, on) => {
  engine(on)
  let sets = 0
  on('config.set', (_, e) => {
    sets++
    return { value: e.value }
  })
  await $.session.start(start)

  for (const args of ['exp', 'exp soon', 'exp 32', 'exp 2026-02-30']) {
    expect((await $.command.run(run(args))).text).toContain('exp 30')
  }
  expect(sets).toBe(0)
})

test('/zy-quota exp says so when the option could not be saved', async ($, on) => {
  engine(on)
  on('config.set', () => ({ deny: 'locked by policy' }))
  await $.session.start(start)

  expect((await $.command.run(run('exp 30'))).text).toBe('The renewal date could not be saved: locked by policy')
})
