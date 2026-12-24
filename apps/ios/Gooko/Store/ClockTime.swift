import Foundation

extension Date {
    /// `HH:mm` in this device's time zone, whatever the region's clock is: `14:05`, never `02:05` or `2:05 PM`.
    /// `.dateTime` follows the region, so with a 12-hour clock and no AM or PM it cannot tell 02:05 from 14:05.
    var clockTime: String {
        formatted(
            .verbatim(
                "\(hour: .twoDigits(clock: .twentyFourHour, hourCycle: .zeroBased)):\(minute: .twoDigits)",
                timeZone: .current, calendar: .current))
    }
}
