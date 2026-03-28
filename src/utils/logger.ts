import winston from 'winston';
import path from 'path';

export class Logger {
  private logger: winston.Logger;

  constructor(service: string) {
    this.logger = winston.createLogger({
      level: process.env.LOG_LEVEL || 'info',
      format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.errors({ stack: true }),
        winston.format.json()
      ),
      defaultMeta: { service },
      transports: [
        // Console output
        new winston.transports.Console({
          format: winston.format.combine(
            winston.format.colorize(),
            winston.format.simple(),
            winston.format.printf(({ timestamp, level, message, service }) => {
              return `${timestamp} [${service}] ${level}: ${message}`;
            })
          )
        })
      ]
    });

    // Add file transport if LOG_FILE is specified
    if (process.env.LOG_FILE) {
      const logDir = path.dirname(process.env.LOG_FILE);
      // Ensure log directory exists
      require('fs').mkdirSync(logDir, { recursive: true });
      
      this.logger.add(new winston.transports.File({
        filename: process.env.LOG_FILE
      }));
    }
  }

  info(message: string, meta?: any) {
    this.logger.info(message, meta);
  }

  error(message: string, meta?: any) {
    this.logger.error(message, meta);
  }

  warn(message: string, meta?: any) {
    this.logger.warn(message, meta);
  }

  debug(message: string, meta?: any) {
    this.logger.debug(message, meta);
  }
}