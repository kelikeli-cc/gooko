import Foundation
import Testing

@testable import Gooko

@Suite("Scheduled tasks and background commands")
struct RoutineTests {
    private func decode<T: Decodable>(_ json: String) throws -> T {
        try JSONDecoder().decode(T.self, from: Data(json.utf8))
    }

    @Test("A one-time task that ran and a follow-up that is over have ended; a paused one has not")
    func ended() throws {
        let list: RoutineList = try decode(
            """
            {"schedules":[
              {"id":"cron","name":"Report","enabled":false,"kind":"cron","nextRunAt":null,"lastStatus":"ok"},
              {"id":"past","name":"Reminder","enabled":false,"kind":"once","runAt":1000,"nextRunAt":null},
              {"id":"ahead","name":"Reminder","enabled":false,"kind":"once","runAt":9000000,"nextRunAt":null},
              {"id":"told","name":"Follow-up","enabled":false,"kind":"watch","untilAt":9000000,"nextRunAt":null,"lastStatus":"notified"},
              {"id":"on","name":"Follow-up","enabled":true,"kind":"watch","untilAt":1000,"nextRunAt":5000000}
            ]}
            """)
        let now = Date(timeIntervalSince1970: 5000)
        #expect(list.schedules.filter { $0.hasEnded(now: now) }.map(\.id) == ["past", "told"])
    }

    @Test("Each streak of skipped runs is one line")
    func skippedRuns() throws {
        let runs = try ["ok", "skipped", "skipped", "error", "skipped"].enumerated().map { index, status in
            try decode("{\"id\":\(index),\"startedAt\":1,\"status\":\"\(status)\"}") as RoutineRun
        }
        let grouped = RoutineRun.grouped(runs)
        #expect(grouped.map(\.run.id) == [0, 1, 3, 4])
        #expect(grouped.map(\.count) == [1, 2, 1, 1])
    }

    @Test("A command that broke by itself failed; one that was stopped or finished did not")
    func jobOutcome() throws {
        func job(_ state: String, _ exit: String = "") throws -> BackgroundJob {
            try decode(
                "{\"id\":\"j\",\"description\":\"Tests\",\"command\":\"make\",\"state\":\"\(state)\",\"startedAt\":0,\"endedAt\":65000\(exit),\"tail\":\"one\\ntwo\\n  \\n\"}"
            )
        }
        #expect(try job("exited", ",\"exitCode\":1").failed && job("timed_out").failed && job("lost").failed)
        #expect(try !job("exited", ",\"exitCode\":0").failed && !job("stopped").failed && !job("running").failed)
        #expect(try job("running").lastLine == "two")
    }
}
