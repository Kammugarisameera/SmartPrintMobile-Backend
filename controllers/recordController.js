const AcademicRecord = require("../models/AcademicRecord");
const HttpError = require("../utils/httpError");
const {
  getOriginalName,
  inspectUpload,
  removeFile,
  resolveFile
} = require("../services/fileService");

const FIELDS = [
  "title",
  "subject",
  "description",
  "year",
  "semester",
  "branch",
  "price",
  "allowDownload",
  "isActive"
];

const pickFields = (body) =>
  Object.fromEntries(
    FIELDS.filter((field) => body?.[field] !== undefined).map((field) => [
      field,
      body[field]
    ])
  );

// Records for one year, semester and branch
exports.getRecords = async (req, res) => {
  const filter = { isActive: true };

  if (req.query.year) filter.year = Number(req.query.year) || 0;
  if (req.query.semester) filter.semester = Number(req.query.semester) || 0;
  if (req.query.branch) filter.branch = String(req.query.branch);

  const records = await AcademicRecord.find(filter)
    .sort({ subject: 1, title: 1 })
    .lean();

  res.json(
    records.map((record) => ({
      ...record,
      hasFile: Boolean(record.fileUrl),
      // The app gets a file address only when downloading is allowed
      fileUrl: record.allowDownload ? record.fileUrl : ""
    }))
  );
};

exports.getAdminRecords = async (req, res) => {
  res.json(await AcademicRecord.find().sort({ createdAt: -1 }));
};

exports.createRecord = async (req, res) => {
  res.status(201).json(await AcademicRecord.create(pickFields(req.body)));
};

async function findRecord(id) {
  const record = await AcademicRecord.findById(id);

  if (!record) throw new HttpError(404, "Academic record not found");

  return record;
}

exports.updateRecord = async (req, res) => {
  const record = await findRecord(req.params.id);

  record.set(pickFields(req.body));
  await record.save();

  res.json(record);
};

// Hidden from customers. Old orders still refer to it, so it is kept.
exports.deleteRecord = async (req, res) => {
  const record = await findRecord(req.params.id);

  record.isActive = false;
  await record.save();

  res.json({ message: "Academic record hidden", record });
};

exports.uploadRecordFile = async (req, res) => {
  if (!req.file) throw new HttpError(400, "Please select a PDF or image");

  const pages = await inspectUpload(req.file);
  const record = await AcademicRecord.findById(req.params.id);

  if (!record) {
    await removeFile(req.file.path);
    throw new HttpError(404, "Academic record not found");
  }

  const oldFile = resolveFile(record.fileUrl);

  record.fileUrl = `/uploads/records/${req.file.filename}`;
  record.fileName = getOriginalName(req.file);
  record.pages = pages;
  await record.save();

  if (oldFile) await removeFile(oldFile);

  res.json(record);
};
