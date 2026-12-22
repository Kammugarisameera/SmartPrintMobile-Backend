// A small in-memory stand-in for MongoDB, used only by tests.
// It speaks the MongoDB wire protocol, so mongoose connects to it normally,
// and uses the "mingo" package for queries, updates and aggregation.
// Windows Smart App Control blocks the usual mongodb-memory-server program.
const net = require("node:net");
const mingo = require("mingo");
const { BSON } = require("mongoose").mongo;

const { ObjectId } = BSON;

// Equal text means equal value, used for unique indexes
const toKey = (value) => JSON.stringify(value ?? null);

function createStore() {
  const collections = new Map();

  const getCollection = (name) => {
    if (!collections.has(name)) {
      collections.set(name, {
        documents: [],
        unique: ["_id"],
        // Sparse or partial unique indexes: documents without a value are
        // not compared
        optional: new Set()
      });
    }

    return collections.get(name);
  };

  const findDuplicate = ({ documents, unique, optional }, document) =>
    unique.find(
      (field) =>
        !(optional.has(field) && document[field] == null) &&
        documents.some(
          (other) =>
            other !== document && toKey(other[field]) === toKey(document[field])
        )
    );

  const duplicateError = (field, index = 0) => ({
    index,
    code: 11000,
    errmsg: `E11000 duplicate key error index: ${field}_1`,
    keyPattern: { [field]: 1 }
  });

  function insert(collection, document) {
    const saved = { _id: new ObjectId(), ...document };
    const field = findDuplicate(collection, saved);

    if (field) return duplicateError(field);

    collection.documents.push(saved);
    return null;
  }

  // Plain values of an upsert filter become fields of the new document
  const fromFilter = (filter) =>
    Object.fromEntries(
      Object.entries(filter).filter(
        ([key, value]) =>
          !key.startsWith("$") &&
          !(
            value &&
            typeof value === "object" &&
            Object.keys(value).some((name) => name.startsWith("$"))
          )
      )
    );

  function update(collection, { q, u, multi, upsert, collation, sort }) {
    const { $setOnInsert, ...modifier } = u;
    const change = multi ? mingo.updateMany : mingo.updateOne;
    const backup = collection.documents.map((document) =>
      BSON.deserialize(BSON.serialize(document))
    );
    const result = Object.keys(modifier).length
      ? change(collection.documents, q, modifier, { sort }, { collation })
      : {
          matchedCount: mingo.find(collection.documents, q).all().length,
          modifiedCount: 0
        };

    for (const document of collection.documents) {
      const field = findDuplicate(collection, document);

      if (field) {
        collection.documents = backup;
        return { error: duplicateError(field) };
      }
    }

    if (result.matchedCount > 0 || !upsert) return result;

    const document = { _id: new ObjectId(), ...fromFilter(q) };
    mingo.updateOne([document], {}, {
      $set: { ...$setOnInsert, ...modifier.$set }
    });
    const error = insert(collection, document);

    return error
      ? { error }
      : { matchedCount: 0, modifiedCount: 0, upserted: document };
  }

  const cursor = (name, firstBatch) => ({
    cursor: { id: BSON.Long.ZERO, ns: `test.${name}`, firstBatch }
  });

  const hello = () => ({
    ismaster: true,
    isWritablePrimary: true,
    maxBsonObjectSize: 16777216,
    maxMessageSizeBytes: 48000000,
    maxWriteBatchSize: 100000,
    localTime: new Date(),
    minWireVersion: 0,
    maxWireVersion: 21,
    readOnly: false
  });

  const commands = {
    hello,
    ismaster: hello,
    isMaster: hello,
    ping: () => ({}),
    endSessions: () => ({}),
    create: (command) => {
      getCollection(command.create);
      return {};
    },
    createIndexes(command) {
      const collection = getCollection(command.createIndexes);

      for (const index of command.indexes) {
        if (!index.unique) continue;

        const field = Object.keys(index.key)[0];

        collection.unique.push(field);
        if (index.sparse || index.partialFilterExpression) {
          collection.optional.add(field);
        }
      }

      return {};
    },
    insert(command) {
      const collection = getCollection(command.insert);
      const writeErrors = [];
      let n = 0;

      command.documents.forEach((document, index) => {
        const error = insert(collection, document);

        if (error) writeErrors.push({ ...error, index });
        else n += 1;
      });

      return { n, ...(writeErrors.length ? { writeErrors } : {}) };
    },
    find(command) {
      const { documents } = getCollection(command.find);
      let result = mingo.find(
        documents,
        command.filter || {},
        command.projection,
        { collation: command.collation }
      );

      if (command.sort) result = result.sort(command.sort);
      if (command.skip) result = result.skip(command.skip);
      if (command.limit) result = result.limit(Math.abs(command.limit));

      return cursor(command.find, result.all());
    },
    aggregate(command) {
      const { documents } = getCollection(command.aggregate);

      return cursor(
        command.aggregate,
        mingo.aggregate(documents, command.pipeline, {
          collation: command.collation
        })
      );
    },
    update(command) {
      const collection = getCollection(command.update);
      const writeErrors = [];
      const upserted = [];
      let n = 0;
      let nModified = 0;

      command.updates.forEach((operation, index) => {
        const result = update(collection, operation);

        if (result.error) {
          writeErrors.push({ ...result.error, index });
          return;
        }

        n += result.matchedCount;
        nModified += result.modifiedCount;

        if (result.upserted) {
          n += 1;
          upserted.push({ index, _id: result.upserted._id });
        }
      });

      return {
        n,
        nModified,
        ...(upserted.length ? { upserted } : {}),
        ...(writeErrors.length ? { writeErrors } : {})
      };
    },
    delete(command) {
      const collection = getCollection(command.delete);
      let n = 0;

      for (const { q, limit } of command.deletes) {
        const found = mingo.find(collection.documents, q).all();
        const removed = new Set(limit ? found.slice(0, 1) : found);

        collection.documents = collection.documents.filter(
          (document) => !removed.has(document)
        );
        n += removed.size;
      }

      return { n };
    },
    findAndModify(command) {
      const collection = getCollection(command.findAndModify);
      let matches = mingo.find(collection.documents, command.query || {});

      if (command.sort) matches = matches.sort(command.sort);

      const [found] = matches.all();

      if (!found) return { value: null, lastErrorObject: { n: 0 } };

      const before = BSON.deserialize(BSON.serialize(found));

      if (command.remove) {
        collection.documents.splice(collection.documents.indexOf(found), 1);
        return { value: before, lastErrorObject: { n: 1 } };
      }

      // The full query is needed again for "$" positions
      const result = update(collection, {
        q: { $and: [{ _id: found._id }, command.query || {}] },
        u: command.update
      });

      if (result.error) {
        return { ok: 0, code: 11000, errmsg: result.error.errmsg };
      }

      const after = collection.documents.find(
        (document) => toKey(document._id) === toKey(before._id)
      );
      const value = command.new ? after : before;

      return {
        value: command.fields
          ? mingo.find([value], {}, command.fields).all()[0]
          : value,
        lastErrorObject: { n: 1, updatedExisting: true }
      };
    }
  };

  return function run(command) {
    const name = Object.keys(command)[0];
    const handler = commands[name];

    if (!handler) {
      return { ok: 0, code: 59, errmsg: `Test database: no command ${name}` };
    }

    try {
      return { ok: 1, ...handler(command) };
    } catch (error) {
      return { ok: 0, code: 1, errmsg: `Test database: ${error.stack}` };
    }
  };
}

// Read one message and return its command
function readMessage(message) {
  if (message.readInt32LE(12) === 2004) {
    // Old style "hello" used for the first handshake
    const start = message.indexOf(0, 20) + 1 + 8;
    return { legacy: true, command: BSON.deserialize(message.subarray(start)) };
  }

  let command = {};
  let position = 20;

  while (position < message.length) {
    const kind = message[position];
    const size = message.readInt32LE(position + 1);
    const end = position + 1 + size;

    if (kind === 0) {
      command = {
        ...BSON.deserialize(message.subarray(position + 1, end)),
        ...command
      };
    } else {
      const nameEnd = message.indexOf(0, position + 5);
      const name = message.toString("utf8", position + 5, nameEnd);
      const documents = [];

      for (let at = nameEnd + 1; at < end; ) {
        const length = message.readInt32LE(at);
        documents.push(BSON.deserialize(message.subarray(at, at + length)));
        at += length;
      }

      command = { ...command, [name]: documents };
    }

    position = end;
  }

  return { legacy: false, command };
}

function writeMessage(requestId, legacy, reply) {
  const body = BSON.serialize(reply);
  const prefix = Buffer.alloc(legacy ? 36 : 21);

  prefix.writeInt32LE(prefix.length + body.length, 0);
  prefix.writeInt32LE(requestId, 8);
  prefix.writeInt32LE(legacy ? 1 : 2013, 12);
  if (legacy) prefix.writeInt32LE(1, 32);

  return Buffer.concat([prefix, body]);
}

async function startTestDatabase(port = 0) {
  const run = createStore();
  const sockets = new Set();

  const server = net.createServer((socket) => {
    let pending = Buffer.alloc(0);

    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    socket.on("data", (data) => {
      pending = Buffer.concat([pending, data]);

      while (pending.length >= 4 && pending.length >= pending.readInt32LE(0)) {
        const size = pending.readInt32LE(0);
        const message = pending.subarray(0, size);
        const { legacy, command } = readMessage(message);

        pending = pending.subarray(size);
        socket.write(
          writeMessage(message.readInt32LE(4), legacy, run(command))
        );
      }
    });
  });

  await new Promise((resolve) => server.listen(port, "127.0.0.1", resolve));

  return {
    uri: `mongodb://127.0.0.1:${server.address().port}/test`,
    stop: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise((resolve) => server.close(resolve));
    }
  };
}

module.exports = { startTestDatabase };
