"""Examples for the records, history, proposals and conversations."""

from collections.abc import Callable
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import cast

import pytest

from custom_components.tankkeeper.domain import (
    CODE_LIFETIME,
    MAX_CODE_ATTEMPTS,
    MAX_CONVERSATION_MESSAGES,
    MAX_RECORDED_MESSAGES,
    SNIPPET_AFTER,
    SNIPPET_BEFORE,
    UNTITLED,
    CodeExpiredError,
    CodeWrongError,
    Collection,
    Conversation,
    ConversationFullError,
    DeleteRequest,
    HistoryEntry,
    InvalidInputError,
    Message,
    NotFoundError,
    NothingToChangeError,
    NotYourProposalError,
    ProposalClosedError,
    ProposalState,
    Record,
    RecordChangedError,
    Source,
    TankState,
    TooManyAttemptsError,
    apply_changes,
    apply_proposal,
    apply_reviewed,
    changes_in_conversation,
    check_code,
    check_delete,
    content_numbers,
    delete_conversation,
    dose_for_volume,
    expire_proposal,
    merge_record,
    next_content_number,
    plan_changes,
    propose,
    record_turn,
    reject_proposal,
    rename_conversation,
    save_conversation,
    search_conversations,
    undo_changes,
)

NOW = datetime(2026, 11, 26, 12, 0, tzinfo=UTC)
CODE = "ABC234"


def _state_with_proposal(
    *, user_id: str | None = "u1", conversation_id: str | None = "c1", source: Source = Source.MCP
) -> TankState:
    state = TankState()
    propose(
        state,
        plan_changes(state, [(Collection.NOTES, "n1", {"text": "hello"})]),
        proposal_id="p1",
        code=CODE,
        now=NOW,
        source=source,
        user_id=user_id,
        conversation_id=conversation_id,
        tool="add_note",
        summary="Add a note",
        reason="Because",
        evidence=None,
    )
    return state


def _apply(
    state: TankState,
    code: str = CODE,
    *,
    now: datetime = NOW,
    user_id: str | None = "u1",
    conversation_id: str | None = "c1",
) -> HistoryEntry:
    return apply_proposal(
        state,
        "p1",
        code,
        history_id="h1",
        now=now,
        source=Source.MCP,
        user_id=user_id,
        conversation_id=conversation_id,
    )


def _set(
    state: TankState, history_id: str, collection: Collection, record_id: str, after: Record | None
) -> HistoryEntry:
    return apply_changes(
        state,
        plan_changes(state, [(collection, record_id, after)]),
        history_id=history_id,
        now=NOW,
        source=Source.PANEL,
        conversation_id=None,
        summary=history_id,
    )


def test_plan_changes_leaves_out_records_already_there() -> None:
    state = TankState()
    _set(state, "h1", Collection.NOTES, "a", {"x": 1})

    changes = plan_changes(state, [(Collection.NOTES, "a", {"x": 1}), (Collection.NOTES, "b", {"y": 2})])

    assert [change.record_id for change in changes] == ["b"]
    assert changes[0].before is None


def test_plan_changes_with_nothing_new_raises() -> None:
    with pytest.raises(NothingToChangeError):
        plan_changes(TankState(), [(Collection.NOTES, "a", None)])


def test_apply_changes_deletes_a_record_set_to_none() -> None:
    state = TankState()
    _set(state, "h1", Collection.NOTES, "a", {"x": 1})

    entry = _set(state, "h2", Collection.NOTES, "a", None)

    assert state.get(Collection.NOTES, "a") is None
    assert entry.changes[0].before == {"x": 1}
    assert [item.id for item in state.history] == ["h1", "h2"]


def test_apply_changes_changes_nothing_when_one_record_moved_on() -> None:
    state = TankState()
    _set(state, "h1", Collection.NOTES, "a", {"x": 1})
    stale = plan_changes(state, [(Collection.NOTES, "b", {"y": 1}), (Collection.NOTES, "a", {"x": 2})])
    _set(state, "h2", Collection.NOTES, "a", {"x": 3})

    with pytest.raises(RecordChangedError):
        apply_changes(
            state, stale, history_id="h3", now=NOW, source=Source.PANEL, conversation_id=None, summary="stale"
        )

    assert state.get(Collection.NOTES, "b") is None
    assert len(state.history) == 2


def test_undo_changes_puts_records_back_in_reverse_order() -> None:
    state = TankState()
    _set(state, "h1", Collection.NOTES, "a", {"x": 1})
    entry = apply_changes(
        state,
        plan_changes(state, [(Collection.NOTES, "a", {"x": 2}), (Collection.NOTES, "b", {"y": 1})]),
        history_id="h2",
        now=NOW,
        source=Source.PANEL,
        conversation_id=None,
        summary="two",
    )

    undo = undo_changes(entry)
    apply_changes(state, undo, history_id="h3", now=NOW, source=Source.PANEL, conversation_id=None, summary="undo")

    assert [change.record_id for change in undo] == ["b", "a"]
    assert state.records[Collection.NOTES] == {"a": {"x": 1}}


def test_lookups_raise_not_found() -> None:
    state = TankState()
    with pytest.raises(NotFoundError):
        state.require(Collection.TANK, "tank")
    with pytest.raises(NotFoundError):
        state.history_entry("h1")
    with pytest.raises(NotFoundError):
        state.proposal("p1")
    with pytest.raises(NotFoundError):
        state.conversation("c1")


def test_require_returns_the_record() -> None:
    state = TankState()
    _set(state, "h1", Collection.TANK, "tank", {"name": "Tank"})
    assert state.require(Collection.TANK, "tank") == {"name": "Tank"}
    assert state.history_entry("h1").summary == "h1"


def test_apply_proposal_with_the_code_applies_it_once() -> None:
    state = _state_with_proposal()

    entry = _apply(state, " abc234 ")

    proposal = state.proposal("p1")
    assert state.get(Collection.NOTES, "n1") == {"text": "hello"}
    assert entry.proposal_id == "p1"
    assert entry.conversation_id == "c1"
    assert proposal.state is ProposalState.APPLIED
    assert proposal.history_id == "h1"
    assert proposal.decided == NOW
    with pytest.raises(ProposalClosedError):
        _apply(state)


def test_wrong_code_counts_attempts_until_locked() -> None:
    state = _state_with_proposal()
    for attempt in range(1, MAX_CODE_ATTEMPTS + 1):
        with pytest.raises(CodeWrongError):
            _apply(state, "ZZZZZZ")
        assert state.proposal("p1").failed_attempts == attempt

    with pytest.raises(TooManyAttemptsError):
        _apply(state)
    assert state.get(Collection.NOTES, "n1") is None


def test_code_expires() -> None:
    state = _state_with_proposal()
    with pytest.raises(CodeExpiredError):
        _apply(state, now=NOW + CODE_LIFETIME)
    _apply(state, now=NOW + CODE_LIFETIME - timedelta(seconds=1))


def test_code_works_only_for_the_person_and_conversation() -> None:
    state = _state_with_proposal()
    with pytest.raises(NotYourProposalError):
        _apply(state, user_id="u2")
    with pytest.raises(NotYourProposalError):
        _apply(state, conversation_id="c2")
    with pytest.raises(NotYourProposalError):
        _apply(state, conversation_id=None)
    assert state.proposal("p1").failed_attempts == 0


def test_proposal_without_conversation_works_from_any_conversation() -> None:
    state = _state_with_proposal(conversation_id=None)
    _apply(state, conversation_id="any")
    assert state.proposal("p1").state is ProposalState.APPLIED


def test_check_code_on_a_rejected_proposal() -> None:
    state = _state_with_proposal()
    rejected = reject_proposal(state, "p1", now=NOW, user_id="u1")
    assert rejected.state is ProposalState.REJECTED
    assert rejected.decided == NOW
    with pytest.raises(ProposalClosedError):
        check_code(rejected, CODE, now=NOW, user_id="u1", conversation_id="c1")
    with pytest.raises(ProposalClosedError):
        reject_proposal(state, "p1", now=NOW, user_id="u1")


def test_a_reviews_proposal_applies_itself_once_with_nobody_as_the_person() -> None:
    state = _state_with_proposal(user_id=None, conversation_id=None, source=Source.REVIEW)

    entry = apply_reviewed(state, "p1", history_id="h1", now=NOW)

    assert (entry.source, entry.user_id, entry.proposal_id) == (Source.REVIEW, None, "p1")
    assert state.records[Collection.NOTES]["n1"] == {"text": "hello"}
    assert state.proposal("p1").state is ProposalState.APPLIED
    with pytest.raises(ProposalClosedError):
        apply_reviewed(state, "p1", history_id="h2", now=NOW)


def test_only_a_reviews_proposal_applies_itself() -> None:
    state = _state_with_proposal()

    with pytest.raises(InvalidInputError):
        apply_reviewed(state, "p1", history_id="h1", now=NOW)
    assert state.proposal("p1").state is ProposalState.PENDING


def test_an_expired_proposal_is_closed_without_its_changes() -> None:
    state = _state_with_proposal()

    expired = expire_proposal(state, "p1", now=NOW + CODE_LIFETIME)

    assert (expired.state, expired.decided) == (ProposalState.EXPIRED, NOW + CODE_LIFETIME)
    assert Collection.NOTES not in state.records or "n1" not in state.records[Collection.NOTES]
    with pytest.raises(ProposalClosedError):
        expire_proposal(state, "p1", now=NOW)


def test_only_the_person_who_proposed_can_reject() -> None:
    state = _state_with_proposal()
    with pytest.raises(NotYourProposalError):
        reject_proposal(state, "p1", now=NOW, user_id="u2")
    assert state.proposal("p1").state is ProposalState.PENDING


def test_save_conversation_keeps_a_conversation_within_its_size() -> None:
    state = TankState()

    def save(count: int) -> Conversation:
        return save_conversation(
            state,
            conversation_id="c1",
            now=NOW,
            source=Source.MCP,
            user_id="u1",
            title=None,
            summary=None,
            messages=[Message(role="user", text="x")] * count,
        )

    assert len(save(MAX_CONVERSATION_MESSAGES - 1).messages) == MAX_CONVERSATION_MESSAGES - 1
    assert len(save(1).messages) == MAX_CONVERSATION_MESSAGES
    with pytest.raises(ConversationFullError):
        save(1)
    assert len(state.conversations["c1"].messages) == MAX_CONVERSATION_MESSAGES


def test_save_conversation_creates_then_appends() -> None:
    state = TankState()
    first = save_conversation(
        state,
        conversation_id="c1",
        now=NOW,
        source=Source.MCP,
        user_id="u1",
        title=None,
        summary=None,
        messages=[],
    )
    assert (first.title, first.summary, first.messages) == ("", "", ())

    later = NOW + timedelta(hours=1)
    second = save_conversation(
        state,
        conversation_id="c1",
        now=later,
        source=Source.ASSIST,
        user_id="u2",
        title="Algae",
        summary=None,
        messages=[Message(role="user", text="Green spots")],
    )
    third = save_conversation(
        state,
        conversation_id="c1",
        now=later,
        source=Source.ASSIST,
        user_id="u2",
        title=None,
        summary="Dosed less",
        messages=[Message(role="assistant", text="Cut the dose")],
    )

    assert second.started == NOW
    assert second.updated == later
    assert second.source is Source.MCP
    assert (third.title, third.summary) == ("Algae", "Dosed less")
    assert [message.text for message in third.messages] == ["Green spots", "Cut the dose"]


def _conversation(conversation_id: str, updated: datetime, title: str, *texts: str) -> Conversation:
    return Conversation(
        id=conversation_id,
        source=Source.MCP,
        user_id=None,
        started=NOW,
        updated=updated,
        title=title,
        summary="",
        messages=tuple(Message(role="user", text=text) for text in texts),
    )


def test_search_conversations_matches_any_text_newest_first() -> None:
    state = TankState()
    for conversation in (
        _conversation("old", NOW, "Algae"),
        _conversation("new", NOW + timedelta(days=1), "Plants", "some ALGAE here"),
        _conversation("none", NOW, "Fish"),
    ):
        state.conversations[conversation.id] = conversation

    assert [item.id for item in search_conversations(state, "algae")] == ["new", "old"]


def test_changes_in_conversation() -> None:
    state = TankState()
    apply_changes(
        state,
        plan_changes(state, [(Collection.NOTES, "a", {"x": 1})]),
        history_id="h1",
        now=NOW,
        source=Source.MCP,
        conversation_id="c1",
        summary="in",
    )
    _set(state, "h2", Collection.NOTES, "b", {"x": 1})
    assert [entry.id for entry in changes_in_conversation(state, "c1")] == ["h1"]


def test_merge_record_copies() -> None:
    current: Record = {"a": 1, "b": 2}
    merged = merge_record(current, {"b": 3})
    assert merged == {"a": 1, "b": 3}
    assert current == {"a": 1, "b": 2}


@pytest.mark.parametrize(
    ("amount", "per", "volume", "expected"),
    [(5, 100, 60, 3.0), (1, 40, 54, 1.4), (2.5, 50, 45, 2.3), (0, 10, 10, 0.0), (1, 10, 0, 0.0)],
)
def test_dose_for_volume(amount: float, per: float, volume: float, expected: float) -> None:
    assert dose_for_volume(amount, per, volume) == expected


def test_dose_for_volume_rounds_half_up() -> None:
    assert dose_for_volume(1, 20, 1) == 0.1
    assert dose_for_volume(1, 1, 1.25, step_ml=0.5) == 1.5


@pytest.mark.parametrize(
    ("amount", "per", "volume", "step"), [(-1, 1, 1, 0.1), (1, 0, 1, 0.1), (1, 1, -1, 0.1), (1, 1, 1, 0)]
)
def test_dose_for_volume_rejects_bad_input(amount: float, per: float, volume: float, step: float) -> None:
    with pytest.raises(ValueError, match="positive"):
        dose_for_volume(amount, per, volume, step)


def test_state_json_round_trip() -> None:
    state = _state_with_proposal()
    _apply(state)
    state.proposals["p2"] = replace(state.proposal("p1"), id="p2", state=ProposalState.PENDING, decided=None)
    save_conversation(
        state,
        conversation_id="c1",
        now=NOW,
        source=Source.MCP,
        user_id="u1",
        title="t",
        summary="s",
        messages=[Message(role="user", text="hi")],
    )
    state.light_log.append({"time": "2026-11-26T12:00:00+00:00", "light_id": "l1", "kind": "on"})

    assert TankState.from_json(state.to_json()) == state


def test_from_json_reads_a_store_from_before_the_light_log() -> None:
    data = TankState().to_json()
    del data["light_log"]

    assert TankState.from_json(data).light_log == []


def test_from_json_reads_a_store_from_before_reviews() -> None:
    data = TankState().to_json()
    del data["reviews"]

    assert TankState.from_json(data).reviews == []


def test_from_json_reads_history_from_before_the_user() -> None:
    state = _state_with_proposal()
    _apply(state)
    data = state.to_json()
    for entry in cast(list[Record], data["history"]):
        del entry["user_id"]

    assert TankState.from_json(data).history[0].user_id is None


def test_delete_conversation_keeps_its_changes() -> None:
    state = TankState()
    save_conversation(
        state, conversation_id="c1", now=NOW, source=Source.MCP, user_id="u1", title="t", summary=None, messages=[]
    )
    apply_changes(
        state,
        plan_changes(state, [(Collection.NOTES, "n1", {"topic": "x"})]),
        history_id="h1",
        now=NOW,
        source=Source.MCP,
        user_id="u1",
        conversation_id="c1",
        summary="Note",
    )

    delete_conversation(state, "c1")

    assert state.conversations == {}
    assert state.history[0].conversation_id == "c1"
    with pytest.raises(NotFoundError):
        delete_conversation(state, "c1")


def test_from_json_tolerates_a_missing_collection() -> None:
    data = TankState().to_json()
    data["records"] = {"notes": {"a": {"x": 1}}}
    state = TankState.from_json(data)
    assert state.records[Collection.TANK] == {}
    assert state.records[Collection.NOTES] == {"a": {"x": 1}}


def _first(data: Record, key: str) -> Record:
    return cast(list[Record], data[key])[0]


def _corrupt_summary(data: Record) -> None:
    _first(data, "history")["summary"] = 1


def _corrupt_changes(data: Record) -> None:
    _first(data, "history")["changes"] = "x"


def _corrupt_change(data: Record) -> None:
    _first(data, "history")["changes"] = ["x"]


def _corrupt_attempts(data: Record) -> None:
    _first(data, "proposals")["failed_attempts"] = "1"


def _corrupt_attempts_bool(data: Record) -> None:
    _first(data, "proposals")["failed_attempts"] = True


@pytest.mark.parametrize(
    "corrupt", [_corrupt_summary, _corrupt_changes, _corrupt_change, _corrupt_attempts, _corrupt_attempts_bool]
)
def test_from_json_rejects_wrong_types(corrupt: Callable[[Record], None]) -> None:
    state = _state_with_proposal()
    _apply(state)
    data = state.to_json()
    corrupt(data)

    with pytest.raises(TypeError):
        TankState.from_json(data)


def _said(conversation_id: str, *messages: tuple[str, str], title: str = "", summary: str = "") -> Conversation:
    return Conversation(
        id=conversation_id,
        source=Source.ASSIST,
        user_id="u1",
        started=NOW,
        updated=NOW,
        title=title,
        summary=summary,
        messages=tuple(Message(role=role, text=text) for role, text in messages),
    )


def test_a_match_prefers_what_was_said_then_the_title_summary_and_tool_calls() -> None:
    chat = _said(
        "c1",
        ("tool", "get_log nitrate"),
        ("user", "Is nitrate high?"),
        ("assistant", "Nitrate is 20 ppm."),
        title="Nitrate",
        summary="nitrate talk",
    )

    found = chat.match("NITRATE")

    assert found is not None
    assert (found.field, found.index, found.role) == ("message", 1, "user")
    assert found.snippet[found.start : found.end] == "nitrate"
    assert found.to_json() == {
        "field": "message",
        "index": 1,
        "role": "user",
        "snippet": "Is nitrate high?",
        "start": 3,
        "end": 10,
    }
    title = _said("c2", ("tool", "x"), title="Algae", summary="algae")
    summary = _said("c3", ("tool", "x"), summary="Green algae")
    tool = _said("c4", ("tool", "algae count"))
    for item, field, index in ((title, "title", None), (summary, "summary", None), (tool, "message", 0)):
        hit = item.match("algae")
        assert hit is not None
        assert (hit.field, hit.index) == (field, index)
    assert chat.match("shrimp") is None
    assert not chat.text_contains("shrimp")
    assert chat.text_contains("20 PPM")


def test_a_snippet_is_cut_around_the_match_on_one_line() -> None:
    before = "a" * (SNIPPET_BEFORE + 10)
    after = "b" * (SNIPPET_AFTER + 10)
    chat = _said("c1", ("assistant", f"{before}\nKEY\t{after}"))

    found = chat.match("key")

    assert found is not None
    assert found.snippet == f"…{'a' * (SNIPPET_BEFORE - 1)} KEY {'b' * (SNIPPET_AFTER - 1)}…"
    assert found.snippet[found.start : found.end] == "KEY"
    short = _said("c2", ("user", "a key")).match("key")
    assert short is not None
    assert (short.snippet, short.start, short.end) == ("a key", 2, 5)


def test_a_conversation_is_named_by_its_title_or_first_message() -> None:
    assert _said("c1", ("user", "Hi"), title="Algae").name() == "Algae"
    assert _said("c2", ("tool", "x"), ("user", "  Why is the water   green?  ")).name() == "Why is the water green?"
    long = _said("c3", ("user", "x" * 200)).name()
    assert len(long) == 80
    assert long.endswith("…")
    assert _said("c4", ("assistant", "Hello"), title="  ").name() == UNTITLED


def test_rename_conversation_keeps_its_place() -> None:
    state = TankState()
    state.conversations["c1"] = _said("c1", ("user", "Hi"), title="Old")

    renamed = rename_conversation(state, "c1", "  New name ")

    assert (renamed.title, renamed.updated) == ("New name", NOW)
    assert state.conversations["c1"] == renamed
    with pytest.raises(InvalidInputError):
        rename_conversation(state, "c1", "   ")
    with pytest.raises(NotFoundError):
        rename_conversation(state, "missing", "x")


def _record(state: TankState, *messages: Message) -> Conversation:
    return record_turn(state, conversation_id="c1", now=NOW, source=Source.ASSIST, user_id="u1", messages=messages)


def test_record_turn_makes_room_by_dropping_the_oldest_tool_calls_first() -> None:
    state = TankState()
    _record(state, *(Message(role="tool", text=f"t{index}") for index in range(10)))
    _record(state, *(Message(role="user", text=f"u{index}") for index in range(MAX_RECORDED_MESSAGES - 10)))

    kept = _record(state, Message(role="user", text="new"), Message(role="assistant", text="reply"))

    assert len(kept.messages) == MAX_RECORDED_MESSAGES
    assert [message.text for message in kept.messages[:8]] == [f"t{index}" for index in range(2, 10)]
    assert [message.text for message in kept.messages[-2:]] == ["new", "reply"]


def test_record_turn_drops_the_oldest_messages_when_no_tool_calls_are_left() -> None:
    state = TankState()
    _record(state, *(Message(role="user", text=f"u{index}") for index in range(MAX_RECORDED_MESSAGES)))

    kept = _record(state, Message(role="user", text="new"), Message(role="assistant", text="reply"))

    assert len(kept.messages) == MAX_RECORDED_MESSAGES
    assert kept.messages[0].text == "u2"
    assert [message.text for message in kept.messages[-2:]] == ["new", "reply"]
    assert kept.started == NOW


def test_a_title_can_be_saved_on_a_long_recorded_conversation() -> None:
    state = TankState()
    _record(state, *(Message(role="user", text="x") for _ in range(MAX_CONVERSATION_MESSAGES + 1)))

    saved = save_conversation(
        state,
        conversation_id="c1",
        now=NOW,
        source=Source.ASSIST,
        user_id="u1",
        title="Long chat",
        summary=None,
        messages=[],
    )

    assert saved.title == "Long chat"
    with pytest.raises(ConversationFullError):
        save_conversation(
            state,
            conversation_id="c1",
            now=NOW,
            source=Source.ASSIST,
            user_id="u1",
            title=None,
            summary=None,
            messages=[Message(role="user", text="x")],
        )


def test_a_delete_needs_its_code_in_time() -> None:
    request = DeleteRequest(conversation_id="c1", user_id="u1", code=CODE, created=NOW)

    check_delete(request, " abc234 ", now=NOW + CODE_LIFETIME - timedelta(seconds=1))
    with pytest.raises(CodeWrongError):
        check_delete(request, "ZZZ999", now=NOW)
    with pytest.raises(CodeExpiredError):
        check_delete(request, CODE, now=NOW + CODE_LIFETIME)
    with pytest.raises(TooManyAttemptsError):
        check_delete(replace(request, failed_attempts=MAX_CODE_ATTEMPTS), CODE, now=NOW)


def test_a_new_contents_item_gets_one_more_than_the_highest_number() -> None:
    contents: dict[str, Record] = {"a": {"name": "Fern"}, "b": {"name": "Moss", "number": 4}}

    assert next_content_number({}) == 1
    assert next_content_number(contents) == 5


def test_a_number_already_taken_is_replaced_when_the_item_is_added() -> None:
    state = TankState()
    _set(state, "h1", Collection.CONTENTS, "a", {"name": "Fern", "number": 1})
    entry = _set(state, "h2", Collection.CONTENTS, "b", {"name": "Moss", "number": 1})

    assert content_numbers(state.records[Collection.CONTENTS]) == {"a": 1, "b": 2}
    assert entry.changes[0].after == {"name": "Moss", "number": 2}


def test_several_items_added_at_once_with_one_number_get_numbers_in_order() -> None:
    state = TankState()
    apply_changes(
        state,
        plan_changes(
            state,
            [
                (Collection.CONTENTS, "a", {"name": "Fern", "number": 1}),
                (Collection.CONTENTS, "b", {"name": "Moss", "number": 1}),
            ],
        ),
        history_id="h1",
        now=NOW,
        source=Source.PANEL,
        conversation_id=None,
        summary="Setup",
    )

    assert content_numbers(state.records[Collection.CONTENTS]) == {"a": 1, "b": 2}


def test_an_item_with_no_number_is_stored_as_it_is() -> None:
    state = TankState()
    _set(state, "h1", Collection.CONTENTS, "a", {"name": "Fern"})

    assert state.records[Collection.CONTENTS]["a"] == {"name": "Fern"}


def test_items_from_before_numbers_count_from_one_in_the_order_they_were_added() -> None:
    contents: dict[str, Record] = {
        "02": {"name": "Moss"},
        "01": {"name": "Fern"},
        "03": {"name": "Rotala", "number": 3},
    }

    assert content_numbers(contents) == {"01": 1, "02": 2, "03": 3}


def test_an_item_stored_with_no_number_never_shares_a_number() -> None:
    contents: dict[str, Record] = {"01": {"name": "Fern"}, "02": {"name": "Moss", "number": 1}}

    assert content_numbers(contents) == {"01": 2, "02": 1}


def test_an_item_put_back_keeps_its_number_from_an_item_stored_with_no_number() -> None:
    state = TankState()
    added = _set(state, "h1", Collection.CONTENTS, "a", {"name": "Fern", "number": 1})
    _set(state, "h2", Collection.CONTENTS, "b", {"name": "Moss"})
    undone = apply_changes(
        state, undo_changes(added), history_id="h3", now=NOW, source=Source.PANEL, conversation_id=None, summary="u"
    )
    apply_changes(
        state, undo_changes(undone), history_id="h4", now=NOW, source=Source.PANEL, conversation_id=None, summary="r"
    )

    assert content_numbers(state.records[Collection.CONTENTS]) == {"a": 1, "b": 2}
