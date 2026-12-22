import { describe, expect, it } from 'vitest'
import { dateText, monthText } from '../src/format.ts'
import { formatImportantDate } from '../src/people/dates.ts'

const now = '2026-12-22'

describe('dates as people read them', () => {
  it('is day, short month, and the year only when it is not this year', () => {
    expect(dateText('2026-12-02', { now })).toBe('2 Dec')
    expect(dateText('2027-01-05', { now })).toBe('5 Jan 2027')
    expect(dateText('2026-12-02', { now, year: 'always' })).toBe('2 Dec 2026')
    expect(dateText('2025-12-02', { now, year: 'never' })).toBe('2 Dec')
  })
  it('has weekdays, long months and 24-hour time', () => {
    expect(dateText('2026-12-22', { now, weekday: 'short' })).toBe('Tue 22 Dec')
    expect(dateText('2026-12-22', { now, weekday: 'long', month: 'long' })).toBe('Tuesday 22 December')
    expect(dateText('2026-12-22T14:05', { now, time: true })).toBe('22 Dec 14:05')
    expect(dateText(new Date(2026, 11, 22, 0, 7), { now, time: true })).toBe('22 Dec 00:07')
    // A date without a time never gains one.
    expect(dateText('2026-12-22', { now, time: true })).toBe('22 Dec')
  })
  it('leaves nothing for nothing, and other text as it is', () => {
    expect(dateText(null)).toBe('')
    expect(dateText('')).toBe('')
    expect(dateText(NaN)).toBe('')
    expect(dateText('soon')).toBe('soon')
  })
  it('names months, and birthdays with or without a year', () => {
    expect(monthText('2026-12-22')).toBe('December 2026')
    expect(formatImportantDate('1946-11-27')).toBe('27 Nov 1946')
    expect(formatImportantDate('--06-24')).toBe('24 Jun')
    expect(formatImportantDate('--02-29')).toBe('29 Feb')
  })
})
