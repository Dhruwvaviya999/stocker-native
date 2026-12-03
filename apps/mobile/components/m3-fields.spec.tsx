/**
 * The Material 3 form fields' contract: the outlined text field keeps its label
 * as the field's accessible name while the label floats, and the range
 * calendar picks a range in two taps without ever offering a day it forbids.
 */

import { fireEvent, screen } from '@testing-library/react-native';

import { DateRangeCalendar, TextInput } from '@/components/form';
import { monthWeeks } from '@/components/form/date-range-calendar';
import { renderWithProviders } from '@/test-utils';

/** The accessible name a calendar day carries, built the way the calendar builds it. */
function dayName(date: Date): string {
  return date.toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
}

describe('TextInput (outlined, floating label)', () => {
  it('keeps the label as the accessible name of the field', async () => {
    await renderWithProviders(<TextInput label="Company code" value="" onChangeText={jest.fn()} />);

    expect(await screen.findByLabelText('Company code')).toBeOnTheScreen();
  });

  it('hides the placeholder while the label rests in the field, and shows it on focus', async () => {
    await renderWithProviders(
      <TextInput label="Username" placeholder="admin01" value="" onChangeText={jest.fn()} />,
    );
    const input = await screen.findByLabelText('Username');
    expect(input.props.placeholderTextColor).toBe('transparent');

    await fireEvent(input, 'focus');

    expect(screen.getByLabelText('Username').props.placeholderTextColor).not.toBe('transparent');
  });

  it('says "required" to a screen reader instead of reading the asterisk', async () => {
    await renderWithProviders(
      <TextInput label="Article name" required value="" onChangeText={jest.fn()} />,
    );

    expect(await screen.findByLabelText('Article name, required')).toBeOnTheScreen();
  });

  it('shows a prefix only once the label has floated', async () => {
    const view = await renderWithProviders(
      <TextInput label="Price" prefix="₹" value="" onChangeText={jest.fn()} />,
    );
    await screen.findByLabelText('Price');
    expect(screen.queryByText('₹')).toBeNull();

    await view.rerender(
      <TextInput label="Price" prefix="₹" value="1499" onChangeText={jest.fn()} />,
    );

    expect(screen.getByText('₹')).toBeOnTheScreen();
  });
});

describe('monthWeeks', () => {
  it('lays a month out in full weeks, Sunday first, with the 1st under its weekday', () => {
    const weeks = monthWeeks(2026, 7);
    const firstWeekday = new Date(2026, 7, 1).getDay();

    expect(weeks.every((week) => week.length === 7)).toBe(true);
    expect(weeks[0]?.[firstWeekday]?.getDate()).toBe(1);
    expect(weeks.flat().filter((day) => day !== null)).toHaveLength(31);
  });
});

describe('DateRangeCalendar', () => {
  const AUG_3 = new Date(2026, 7, 3);

  it('takes the second tap as the end of the range', async () => {
    const onChange = jest.fn();
    await renderWithProviders(<DateRangeCalendar start={AUG_3} end={null} onChange={onChange} />);

    await fireEvent.press(await screen.findByLabelText(dayName(new Date(2026, 7, 5))));

    expect(onChange).toHaveBeenCalledWith(AUG_3, new Date(2026, 7, 5));
  });

  it('swaps the ends when the second tap is before the first', async () => {
    const onChange = jest.fn();
    await renderWithProviders(<DateRangeCalendar start={AUG_3} end={null} onChange={onChange} />);

    await fireEvent.press(await screen.findByLabelText(dayName(new Date(2026, 7, 1))));

    expect(onChange).toHaveBeenCalledWith(new Date(2026, 7, 1), AUG_3);
  });

  it('starts over on a third tap', async () => {
    const onChange = jest.fn();
    await renderWithProviders(
      <DateRangeCalendar start={AUG_3} end={new Date(2026, 7, 6)} onChange={onChange} />,
    );

    await fireEvent.press(await screen.findByLabelText(dayName(new Date(2026, 7, 10))));

    expect(onChange).toHaveBeenCalledWith(new Date(2026, 7, 10), null);
  });

  it('refuses days after the last allowed one, and the months beyond it', async () => {
    const onChange = jest.fn();
    await renderWithProviders(
      <DateRangeCalendar
        start={AUG_3}
        end={null}
        maxDate={new Date(2026, 7, 10)}
        onChange={onChange}
      />,
    );

    const tooLate = await screen.findByLabelText(dayName(new Date(2026, 7, 11)));
    expect(tooLate).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Next month' })).toBeDisabled();

    await fireEvent.press(tooLate);
    expect(onChange).not.toHaveBeenCalled();
  });
});
