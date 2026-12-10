// SPDX-License-Identifier: MIT
pragma solidity ^0.9.0;

/// @title Proof of Score
/// @notice A high-score table for a snake game. A player asks for a game and gets a seed.
/// After playing, the player sends the moves. The contract plays the whole game again from
/// the seed and the moves and only keeps the score that its own replay gives.
contract ProofOfScore {
    uint256 public constant SIZE = 16; // the board is 16 x 16 cells
    uint32 public constant MAX_TICKS = 4096;
    uint256 public constant TOP = 10;

    struct Game {
        address player;
        uint64 seed;
        bool submitted;
    }

    struct Entry {
        address player;
        uint32 score;
        uint32 ticks;
        uint256 gameId;
    }

    mapping(uint256 => Game) public games;
    mapping(address => uint32) public best;
    uint256 public gamesStarted;
    uint256 public scoresAccepted;
    Entry[] private top;

    event GameStarted(uint256 indexed gameId, address indexed player, uint64 seed);
    event ScoreAccepted(uint256 indexed gameId, address indexed player, uint32 score, uint32 ticks, uint256 rank);

    error NoSuchGame(uint256 gameId);
    error NotYourGame(uint256 gameId);
    error AlreadySubmitted(uint256 gameId);
    error BadMoveCount(uint32 ticks, uint256 bytesSent);
    error MovesAfterEnd(uint32 endedAtTick);
    error WrongScore(uint32 claimed, uint32 replayed);

    /// @notice Starts a game for the sender. The seed decides where the food appears.
    function newGame() external returns (uint256 gameId, uint64 seed) {
        gameId = ++gamesStarted;
        seed = uint64(uint256(keccak256(abi.encode(block.prevrandao, blockhash(block.number - 1), msg.sender, gameId)))) | 1;
        games[gameId] = Game(msg.sender, seed, false);
        emit GameStarted(gameId, msg.sender, seed);
    }

    /// @notice Sends the moves of a finished game. Reverts unless the replay gives `claimedScore`.
    /// @param moves two bits per tick, four ticks per byte, lowest bits first: 0 up, 1 right, 2 down, 3 left.
    function submit(uint256 gameId, bytes calldata moves, uint32 ticks, uint32 claimedScore) external returns (uint256 rank) {
        Game storage g = games[gameId];
        if (g.player == address(0)) revert NoSuchGame(gameId);
        if (g.player != msg.sender) revert NotYourGame(gameId);
        if (g.submitted) revert AlreadySubmitted(gameId);
        (uint32 score,, uint32 endedAt) = replay(g.seed, moves, ticks);
        if (endedAt != 0 && endedAt < ticks) revert MovesAfterEnd(endedAt);
        if (score != claimedScore) revert WrongScore(claimedScore, score);
        g.submitted = true;
        scoresAccepted++;
        if (score > best[msg.sender]) best[msg.sender] = score;
        rank = _insert(Entry(msg.sender, score, ticks, gameId));
        emit ScoreAccepted(gameId, msg.sender, score, ticks, rank);
    }

    /// @notice The top scores, best first. Equal scores keep the order they arrived in.
    function leaderboard() external view returns (Entry[] memory) {
        return top;
    }

    /// @notice Plays a game from a seed and moves.
    /// @return score food eaten
    /// @return over true when the snake hit a wall or itself, or filled the board
    /// @return endedAt the tick (1-based) on which the game ended, 0 if it did not end
    function replay(uint64 seed, bytes calldata moves, uint32 ticks)
        public
        pure
        returns (uint32 score, bool over, uint32 endedAt)
    {
        if (ticks == 0 || ticks > MAX_TICKS || moves.length != (uint256(ticks) + 3) / 4) {
            revert BadMoveCount(ticks, moves.length);
        }
        uint8[256] memory body; // ring buffer of the cells the snake is on, tail to head
        uint256 occupied; // one bit per cell
        uint256 tail = 0;
        uint256 len = 3;
        body[0] = uint8(8 * SIZE + 6);
        body[1] = uint8(8 * SIZE + 7);
        body[2] = uint8(8 * SIZE + 8);
        occupied = (1 << (8 * SIZE + 6)) | (1 << (8 * SIZE + 7)) | (1 << (8 * SIZE + 8));
        uint256 heading = 1; // right
        uint64 rng = seed;
        uint256 food;
        (food, rng) = _placeFood(occupied, rng);

        for (uint32 t = 0; t < ticks; t++) {
            if (over) return (score, true, endedAt);
            uint256 d = (uint8(moves[t >> 2]) >> ((t & 3) * 2)) & 3;
            if (d != (heading + 2) & 3) heading = d; // turning straight back is ignored
            uint256 head = body[(tail + len - 1) & 255];
            uint256 x = head % SIZE;
            uint256 y = head / SIZE;
            if ((heading == 0 && y == 0) || (heading == 1 && x == SIZE - 1) || (heading == 2 && y == SIZE - 1)
                    || (heading == 3 && x == 0)) {
                over = true;
                endedAt = t + 1;
                continue;
            }
            uint256 next = heading == 0 ? head - SIZE : heading == 1 ? head + 1 : heading == 2 ? head + SIZE : head - 1;
            bool eat = next == food;
            if (!eat) {
                occupied &= ~(uint256(1) << body[tail]);
                tail = (tail + 1) & 255;
                len--;
            }
            if (occupied & (uint256(1) << next) != 0) {
                over = true;
                endedAt = t + 1;
                continue;
            }
            occupied |= uint256(1) << next;
            body[(tail + len) & 255] = uint8(next);
            len++;
            if (eat) {
                score++;
                if (len == SIZE * SIZE) {
                    over = true;
                    endedAt = t + 1;
                    continue;
                }
                (food, rng) = _placeFood(occupied, rng);
            }
        }
    }

    /// @dev xorshift64*: one random number, then the first free cell from there on.
    function _placeFood(uint256 occupied, uint64 x) private pure returns (uint256 cell, uint64 rng) {
        unchecked {
            x ^= x >> 12;
            x ^= x << 25;
            x ^= x >> 27;
            uint64 r = x * 0x2545F4914F6CDD1D;
            cell = uint256(r >> 32) & 255;
        }
        while (occupied & (uint256(1) << cell) != 0) cell = (cell + 1) & 255;
        rng = x;
    }

    function _insert(Entry memory e) private returns (uint256 rank) {
        uint256 n = top.length;
        uint256 pos = n;
        while (pos > 0 && top[pos - 1].score < e.score) pos--;
        if (pos >= TOP) return 0;
        if (n < TOP) top.push(e);
        for (uint256 i = (n < TOP ? n : TOP - 1); i > pos; i--) top[i] = top[i - 1];
        top[pos] = e;
        return pos + 1;
    }
}
