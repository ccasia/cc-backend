import express, { Request, Response, Application } from 'express';
import cors from 'cors';
import morgan from 'morgan';
import { router } from '@routes/index';
import session from 'express-session';

import cookieParser from 'cookie-parser';

import fileUpload from 'express-fileupload';
import { Video } from '@prisma/client';

// import '@configs/cronjob';
import http from 'http';
import { handleSendMessage, fetchMessagesFromThread, markMessagesService } from '@services/threadService';

import { Socket } from 'socket.io';

import '@helper/processPitchVideo';

import './helper/xeroWebhookWorker';
import './helper/postingLinkApprovedListener';
import { getIo, initializeSocket } from './config/socket';

import '@helper/processPitchVideo';
import './helper/videoDraft';
import './helper/videoDraftWorker';

import dotenv from 'dotenv';
import '@services/google_sheets/sheets';
import fse from 'fs-extra';

import { PrismaSessionStore } from '@quixo3/prisma-session-store';

import Ffmpeg from 'fluent-ffmpeg';
import FfmpegPath from '@ffmpeg-installer/ffmpeg';
import { storage } from '@configs/cloudStorage.config';
import dayjs from 'dayjs';
import passport from 'passport';

import crypto from 'crypto';

import { prisma } from './prisma/prisma';
import { emitReviewNudge, reviewRoom } from '@modules/submission-review/submission-review.room';
import { authorizeReviewSocket } from '@modules/submission-review/submission-review.service';
import { xeroWebhookQueue } from '@utils/queue';
import { isPrimaryInstance } from '@utils/instance';

import { users } from '@utils/activeUsers';
import { mobileRouter } from '@routes/mobile';
import { allNotesRooms, getNoteRole, notesRoomFor } from '@modules/creator-note/creator-note.service';
import { startMasterlistLive } from '@modules/masterlist-live';

import jwt from 'jsonwebtoken';
import { QueueEvents } from 'bullmq';
import connection from './config/redis';

Ffmpeg.setFfmpegPath(FfmpegPath.path);

dotenv.config();

const app: Application = express();

const server = http.createServer(app);

const io = initializeSocket(server);

// expose io to request handlers
app.set('io', io);

app.use(express.static('public'));

app.use((req, res, next) => {
  if (req.path.startsWith('/webhooks')) {
    express.raw({ type: 'application/json' })(req, res, next);
  } else {
    express.json({ limit: '2mb' })(req, res, next);
  }
});

app.use(express.urlencoded({ extended: false }));
app.use(cookieParser());

app.use(
  fileUpload({
    limits: { fileSize: 1024 * 1024 * 1024 },
    useTempFiles: true,
    tempFileDir: '/tmp/',
  }),
);

app.use(
  cors({
    origin: [
      'https://app.cultcreativeasia.com',
      'https://staging.cultcreativeasia.com',
      'http://localhost:3030',
      'http://192.168.100.228',
      'http://192.168.100.55',
      'http://192.168.1.15',
    ],
    credentials: true,
  }),
);

app.use(morgan('combined'));

app.disable('x-powered-by');

app.set('trust proxy', true);

const sessionMiddleware = session({
  name: 'sid',
  secret: process.env.SESSION_SECRET!,
  resave: false,
  saveUninitialized: false,
  proxy: process.env.NODE_ENV === 'production',

  cookie: {
    secure: process.env.CROSS_SITE_COOKIES === 'true' || process.env.NODE_ENV === 'production',
    sameSite: process.env.CROSS_SITE_COOKIES === 'true' ? 'none' : 'lax',
    maxAge: 24 * 60 * 60 * 1000, //expires in 24hours
    httpOnly: true,
  },
  store: new PrismaSessionStore(prisma, {
    checkPeriod: 2 * 60 * 1000,
    dbRecordIdIsSessionId: true,
    dbRecordIdFunction: undefined,
  }),
});

app.use(sessionMiddleware);
// Socket handshakes carry the same `sid` cookie; load the session so web
// (cookie-auth) sockets get an identity in the io.use auth middleware below.
io.engine.use(sessionMiddleware);

app.use(passport.initialize());
app.use(passport.session());

app.use('/mobile', mobileRouter);
app.use(router);

app.post('/webhooks/xero', express.raw({ type: 'application/json', limit: '100mb' }), async (req, res) => {
  try {
    const xeroSignature = req.headers['x-xero-signature'];
    if (!xeroSignature) return res.status(401).send('Missing signature');

    // Verify signature
    const expectedSignature = crypto.createHmac('sha256', process.env.WEBHOOK_KEY!).update(req.body).digest('base64');

    if (xeroSignature !== expectedSignature) return res.status(401).send('Invalid signature');

    const payload = JSON.parse(req.body.toString('utf8'));
    console.log('✅ Xero Webhook Verified:', payload.events?.length ?? 0, 'event(s)');

    if (!payload.events || !payload.events.length) return res.status(200).send('OK');

    // Ack immediately and process events asynchronously so we always respond 2XX well within
    // Xero's ~5s window. Heavy Xero/Prisma work and rate-limit (Retry-After) handling run in
    // helper/xeroWebhookWorker.ts. Enqueue makes no Xero API call, so a failure here is safe to
    // surface as 500 (Xero retries and we simply re-enqueue without touching the daily quota).
    await xeroWebhookQueue.add(
      'xero-webhook',
      { events: payload.events },
      { removeOnComplete: true, removeOnFail: 100 },
    );

    res.status(200).send('OK');
  } catch (error) {
    console.error('ERROR WEBHOOK XERO', error);
    res.status(500).send('Server error');
  }
});

app.get('/webhook/whatsapp', (req: Request, res: Response) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === process.env.WHATSAPP_VERIFY_TOKEN) {
    console.log('Webhook verified successfully');
    return res.status(200).send(challenge); // ✅ Must send challenge back
  }

  console.log('Webhook verification failed');
  return res.sendStatus(403);
});

app.post('/webhook/whatsapp', async (req: Request, res: Response) => {
  res.sendStatus(200);

  try {
    const value = req.body.entry?.[0]?.changes?.[0]?.value;
    if (!value) return;

    // ── Outbound message status updates ──────────────────────────
    if (value?.statuses) {
      const status = value.statuses[0];
      const { id: messageId, recipient_id: phoneNumber, status: statusType, timestamp } = status;
      const sentAt = dayjs(Number(timestamp) * 1000).toDate();

      let data;

      switch (statusType) {
        case 'sent':
          data = await prisma.whatsappMessage.create({
            data: { to: phoneNumber, messageId, sentAt, status: statusType, direction: 'outbound' },
          });
          break;

        case 'delivered':
        case 'read':
          data = await prisma.whatsappMessage.update({
            where: { messageId },
            data: { status: statusType },
          });
          break;

        case 'failed':
          data = await prisma.whatsappMessage.update({
            where: { messageId },
            data: {
              status: 'failed',
            },
          });
          break;
      }

      io.emit('whatsapp-message', data);
    }

    // ── Inbound messages from users ───────────────────────────────
    if (value?.messages) {
      const message = value.messages[0];
      const sentAt = dayjs(Number(message.timestamp) * 1000).toDate();

      let content = '';
      switch (message.type) {
        case 'text':
          content = message.text?.body || '';
          break;
        case 'image':
          content = message.image?.id || '';
          break;
        case 'audio':
          content = message.audio?.id || '';
          break;
        case 'document':
          content = message.document?.id || '';
          break;
        case 'sticker':
          content = message.sticker?.id || '';
          break;
        default:
          content = '';
      }

      const data = await prisma.whatsappMessage.create({
        data: {
          from: message.from,
          message: content,
          type: message.type,
          direction: 'inbound',
          sentAt,
        },
      });

      io.emit('whatsapp-message', data);
    }
  } catch (error) {
    console.error('Webhook processing error:', error);
    // Don't re-send response — 200 already sent
  }
});

app.get('/', (req: Request, res: Response) => {
  res.send(`Your IP is ${req.ip}. ${process.env.NODE_ENV} is running...`);
});

export const clients = new Map();
export const activeProcesses = new Map();
export const queue = new Map();

io.use(async (socket: Socket, next) => {
  try {
    const token = socket.handshake.auth?.token as string | undefined;
    const reviewToken = socket.handshake.auth?.reviewToken as string | undefined;

    // Public review-link page: anonymous, scoped to one submission's room (joined on connection).
    // Deliberately no userId, so it gets no per-user rooms.
    if (!token && typeof reviewToken === 'string' && reviewToken) {
      try {
        socket.data.reviewSubmissionId = await authorizeReviewSocket(reviewToken, socket.handshake.headers.cookie);
        return next();
      } catch {
        return next(new Error('REVIEW_LINK_INVALID'));
      }
    }

    if (!token) {
      // Web clients use cookie sessions, which sessionMiddleware loads onto the
      // handshake request. No session means an anonymous socket, as before.
      // A failed lookup leaves the socket anonymous rather than rejecting it.
      const sessionUserId = (socket.request as Request).session?.userid as string | undefined;

      if (sessionUserId) {
        try {
          const sessionUser = await prisma.user.findUnique({
            where: { id: sessionUserId },
            select: { id: true, status: true },
          });

          if (sessionUser && sessionUser.status !== 'deleted') socket.data.userId = sessionUser.id;
        } catch (error) {
          console.error('Error resolving socket session user:', error);
        }
      }

      return next();
    }

    const payload = jwt.verify(token, process.env.ACCESSKEY!) as {
      userId: string;
    };

    const user = await prisma.user.findUnique({
      where: { id: payload.userId },
      select: { id: true, status: true },
    });

    if (!user || user.status === 'deleted') {
      return next(new Error('UNAUTHENTICATED'));
    }

    // Identity comes from the verified token — never from anything the
    // client tells us later. This is the whole point.
    socket.data.userId = user.id;

    return next();
  } catch (err) {
    // Surfaces as `connect_error` on the client (err.message === "UNAUTHENTICATED").
    // A thrown jwt error (expired/invalid signature) lands here too.
    return next(new Error('UNAUTHENTICATED'));
  }
});

io.on('connection', (socket) => {
  io.emit('onlineUsers', { onlineUsers: clients.size });

  // User rooms use the id verified by the auth middleware above, never the id a client sends,
  // so a socket can't subscribe to another user's notifications or chat events.
  const verifiedUserId = socket.data.userId as string | undefined;

  const reviewSubmissionId = socket.data.reviewSubmissionId as string | undefined;
  if (reviewSubmissionId) {
    // Review-link sockets are anonymous outsiders who only listen for nudges in their one
    // submission's room. Register no handlers for them, so they can't join campaign, thread
    // or upload rooms (those carry full comments, messages and statuses) or send anything.
    socket.join(reviewRoom(reviewSubmissionId));
    return;
  }
  if (verifiedUserId) socket.join(verifiedUserId);

  socket.on('register', () => {
    if (!verifiedUserId) return;
    clients.set(verifiedUserId, socket.id);
    users.set(verifiedUserId, socket.id);
  });

  socket.on('online-user', () => {
    io.emit('onlineUsers', { onlineUsers: clients.size });
  });

  socket.on('join:upload', (data) => {
    socket.join(`upload:${data}`);
  });

  // join/leave campaign rooms for live updates per campaign
  socket.on('join-campaign', (campaignId: string) => {
    if (campaignId) socket.join(campaignId);
  });

  socket.on('leave-campaign', (campaignId: string) => {
    if (campaignId) socket.leave(campaignId);
  });

  // Admin-only creator notes room. The plain campaign room above is joined by
  // clients too, so notes are never emitted there. Unauthorised joins are ignored.
  socket.on('join-campaign-notes', async (campaignId: string) => {
    const userId = socket.data.userId as string | undefined;
    if (!userId || typeof campaignId !== 'string' || !campaignId) return;

    try {
      // Admins and clients get separate rooms, so internal notes never reach a client.
      const role = await getNoteRole(userId, campaignId);
      if (role) socket.join(notesRoomFor(campaignId, role));
    } catch (error) {
      console.error('Error joining creator notes room:', error);
    }
  });

  socket.on('leave-campaign-notes', (campaignId: string) => {
    if (typeof campaignId === 'string' && campaignId) {
      allNotesRooms(campaignId).forEach((room) => socket.leave(room));
    }
  });

  socket.on('cancel-processing', (data) => {
    // const { submissionId } = data;
    const { fileName } = data;

    if (activeProcesses.has(fileName)) {
      const { command, outputPath, inputPath } = activeProcesses.get(fileName);
      // const command = activeProcesses.get(fileName);
      command.kill('SIGKILL'); // Terminate the FFmpeg process
      activeProcesses.delete(fileName);

      const existsOutputPath = fse.pathExistsSync(outputPath);
      const existsInputPath = fse.pathExistsSync(inputPath);

      if (existsOutputPath) {
        fse.unlinkSync(outputPath);
      }

      if (existsInputPath) {
        fse.unlinkSync(inputPath);
      }

      // socket.emit('progress', { file, progress: 0 }); // Reset progress
    }
  });

  socket.on('checkQueue', (data) => {
    if (activeProcesses.has(data?.submissionId)) {
      const item = activeProcesses.get(data.submissionId);
      if (item?.status === 'queue') {
        socket.emit('statusQueue', { status: 'queue' });
      }
    }
  });

  // Joins a room for every thread
  socket.on('room', async (threadId: any) => {
    try {
      // Join the room specified by threadId
      socket.join(threadId);
      //console.log(`Client joined room: ${threadId}`);

      // Fetch old messages using the service
      const oldMessages = await fetchMessagesFromThread(threadId);

      // Emit old messages to the client
      socket.emit('existingMessages', { threadId, oldMessages });
    } catch (error) {
      console.error('Error fetching messages:', error);

      // Optionally, emit an error event to the client
      socket.emit('error', 'Failed to fetch messages');
    }
  });
  // Sends message and saves to database
  socket.on('sendMessage', async (message) => {
    await handleSendMessage(message, io);
    io.to(message.threadId).emit('latestMessage', message);
  });

  socket.on('markMessagesAsSeen', async ({ threadId, userId }) => {
    if (!userId) {
      socket.emit('error', 'User not authenticated.');
      return;
    }

    try {
      const result = await markMessagesService(threadId, userId);
      io.to(threadId).emit('messagesSeen', result);
    } catch (error) {
      console.error('Error marking messages as seen:', error);
      socket.emit('error', 'Failed to mark messages as seen.');
    }
  });

  socket.on('disconnect', () => {
    clients.forEach((value, key) => {
      if (value === socket.id) {
        clients.delete(key);
        users.delete(key);
      }
    });
    io.emit('onlineUsers', { onlineUsers: clients.size });
  });
});

app.post('/video', (req: Request, res: Response) => {
  try {
    const video = req.files;
    console.log(video);
    res.status(200).json({ message: 'Success' });
  } catch (error) {
    res.status(500).json(error);
  }
});

// Every API copy would receive these queue events, so only the primary copy relays them.
// The Redis adapter still delivers its emits to sockets connected to any copy.
// Live Master List: relays the database's 'masterlist_changed' notices to campaign rooms.
startMasterlistLive();

if (isPrimaryInstance) {
  const queueEvents = new QueueEvents('compression-queue', { connection: connection });

  queueEvents.on('progress', ({ data }) => {
    const { submissionId, progress, uploadSessionId, etaSeconds, campaignId } = data as {
      submissionId: string;
      progress: number;
      uploadSessionId: string;
      etaSeconds: number;
      campaignId?: string;
    };

    // The uploader joins `upload:<id>`; the admin submissions page joins the campaign room.
    let target = getIo().to(`upload:${uploadSessionId}`);
    if (campaignId) target = target.to(campaignId);

    target.emit('compression:progress', { submissionId, progress, uploadSessionId, etaSeconds });
  });

  queueEvents.on('completed', ({ returnvalue }) => {
    console.log(returnvalue);
    const { submissionId, uploadSessionId, campaignId, creatorId, video } = returnvalue as unknown as {
      submissionId: string;
      uploadSessionId: string;
      campaignId?: string;
      creatorId?: string;
      video: Video;
    };

    const uploadRoom = `upload:${uploadSessionId}`;
    getIo().to(uploadRoom).emit('status', { submissionId, uploadSessionId, progress: 100, video });

    // Creators join campaign rooms too, so other members get the completion without the video.
    if (campaignId) {
      getIo().to(campaignId).except(uploadRoom).emit('status', { submissionId, uploadSessionId, progress: 100 });

      // Same event the old draft worker sent; v4 submission lists refetch on it.
      getIo().to(campaignId).emit('v4:content:processed', {
        submissionId,
        campaignId,
        hasVideo: true,
        hasPhotos: false,
        hasRawFootage: false,
        processedAt: new Date().toISOString(),
        creatorId,
      });
    }
    emitReviewNudge(submissionId, 'v4:content:processed');
  });
}

if (require.main === module) {
  server.listen(process.env.PORT, async () => {
    console.log(`Listening to port ${process.env.PORT}...`);
    console.log(`${process.env.NODE_ENV} stage is running...`);
  });
}

export { app, server };

// Test
