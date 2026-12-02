import XCTest

/// How long unpinned items stay: what the hub says, and what the settings offer.
final class RetentionTests: XCTestCase {
    func testReadsWhatTheHubSays() throws {
        let json = Data(#"{"ttl_hours":720,"ttl_default_hours":168,"ttl_max_hours":0,"ttl_custom":true}"#.utf8)
        XCTAssertEqual(try Retention(json: json), Retention(hours: 720, defaultHours: 168, maxHours: 0, adjustable: true))
    }

    func testAnOlderHubOnlyReportsIt() throws {
        let r = try Retention(json: Data(#"{"ttl_hours":168}"#.utf8))
        XCTAssertFalse(r.adjustable)
        XCTAssertEqual(r.defaultHours, 168)
    }

    func testGuestsOnlySeeWhatTheHubAllows() {
        XCTAssertEqual(Retention(hours: 168, defaultHours: 168, maxHours: 168, adjustable: true).choices, [1, 24, 72, 168])
    }

    func testAnUnusualTimeIsOfferedAndNeverComesLast() {
        let choices = Retention(hours: 48, defaultHours: 168, maxHours: 0, adjustable: true).choices
        XCTAssertTrue(choices.contains(48))
        XCTAssertEqual(choices.last, 0)
    }

    func testLabels() {
        XCTAssertEqual(Retention.label(0), "never")
        XCTAssertEqual(Retention.label(0.5), "30 minutes")
        XCTAssertEqual(Retention.label(1), "1 hour")
        XCTAssertEqual(Retention.label(24), "1 day")
        XCTAssertEqual(Retention.label(36), "36 hours")
        XCTAssertEqual(Retention.label(168), "7 days")
        XCTAssertEqual(Retention.label(8760), "1 year")
        XCTAssertEqual(Retention.phrase(0), "Never")
        XCTAssertEqual(Retention.phrase(72), "After 3 days")
    }

    func testCountsWhatAShorterTimeWouldDelete() {
        let now = Date(timeIntervalSince1970: 10_000_000)
        let fiveHoursAgo = now.timeIntervalSince1970 * 1000 - 5 * 3_600_000
        let old = Item(id: "a", kind: "text", size: 0, created: fiveHoursAgo, pinned: false, salt: Data())
        let pinned = Item(id: "b", kind: "text", size: 0, created: fiveHoursAgo, pinned: true, salt: Data())
        let fresh = Item(id: "c", kind: "text", size: 0, created: now.timeIntervalSince1970 * 1000 - 60_000, pinned: false, salt: Data())
        let r = Retention(hours: 168, defaultHours: 168, maxHours: 0, adjustable: true)
        XCTAssertEqual(r.wouldDelete([old, pinned, fresh], newHours: 1, now: now), 1)
        XCTAssertEqual(r.wouldDelete([old], newHours: 720, now: now), 0)
        XCTAssertEqual(r.wouldDelete([old], newHours: 0, now: now), 0)
    }
}
