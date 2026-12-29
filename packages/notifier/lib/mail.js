import log from 'log'
import nodemailer from 'nodemailer'
var AWS = require('aws-sdk')

const HOST_NAME = process.env.HOST_NAME || 'disc.gsfc.nasa.gov'
const MAIL_FROM_NAME = process.env.MAIL_FROM_NAME || 'mEditor'
const MAIL_FROM_USERNAME = process.env.MAIL_FROM_USERNAME || 'info'
const ON_MCP = process.env.ON_MCP || false
const AWS_REGION = process.env.AWS_REGION || 'us-east-1'

log.debug('Sending mail from host name: %s', HOST_NAME)
log.debug('Using mail host: %s', process.env.MAIL_HOST)

if (
    process.env.MAIL_RECIPIENT_ALLOWLIST &&
    process.env.MAIL_RECIPIENT_ALLOWLIST.trim()
) {
    log.notice(
        'MAIL_RECIPIENT_ALLOWLIST is active; outbound emails are restricted to: %s',
        process.env.MAIL_RECIPIENT_ALLOWLIST
    )
}

const transporter = nodemailer.createTransport({
    newline: 'unix',
    host: process.env.MAIL_HOST,
    port: 25,
    tls: {
        rejectUnauthorized: false,
    },
})

function extractEmailAddress(rawRecipient) {
    if (!rawRecipient) {
        return ''
    }

    const trimmed = rawRecipient.trim()
    const angleMatch = trimmed.match(/<([^>]+)>/)

    return (angleMatch ? angleMatch[1] : trimmed).trim().toLowerCase()
}

// Split comma-delimited recipient lists without splitting quoted display names
// such as `"Doe, Jane" <jane.doe@nasa.gov>`.
function splitRecipients(recipientList) {
    if (!recipientList || !recipientList.trim()) {
        return []
    }

    return (recipientList.match(/(?:[^,"]|"[^"]*")+/g) || [])
        .map(entry => entry.trim())
        .filter(Boolean)
}

function parseAllowlist(rawValue) {
    if (!rawValue || !rawValue.trim()) {
        return null
    }

    const allowed = rawValue
        .split(',')
        .map(entry => extractEmailAddress(entry))
        .filter(Boolean)

    return allowed.length > 0 ? new Set(allowed) : null
}

function filterRecipientsByAllowlist(recipientList, allowlist) {
    const recipients = splitRecipients(recipientList)

    if (!allowlist) {
        return recipients
    }

    return recipients.filter(entry => allowlist.has(extractEmailAddress(entry)))
}

export function sendMail(subject, text, html, to, cc = '') {
    const allowlist = parseAllowlist(process.env.MAIL_RECIPIENT_ALLOWLIST)
    const filteredTo = filterRecipientsByAllowlist(to, allowlist)
    const filteredCc = filterRecipientsByAllowlist(cc, allowlist)

    if (allowlist && filteredTo.length === 0 && filteredCc.length === 0) {
        log.notice(
            'Skipping email "%s" — no recipients matched MAIL_RECIPIENT_ALLOWLIST (original to: %s, cc: %s)',
            subject,
            to,
            cc
        )
        return Promise.resolve()
    }

    /* If using AWS MCP environment, need to use AWS SDK to send email */
    if (ON_MCP) {
        return new Promise((resolve, reject) => {
            log.debug('Sending email using AWS SDK...')
            AWS.config.update({ region: AWS_REGION })

            const toAddresses = filteredTo.map(extractEmailAddress).filter(Boolean)
            const ccAddresses = filteredCc.map(extractEmailAddress).filter(Boolean)

            var params = {
                Destination: {
                    CcAddresses: ccAddresses,
                    ToAddresses: toAddresses,
                },
                Message: {
                    Body: {
                        Html: {
                            Charset: 'UTF-8',
                            Data: html,
                        },
                    },
                    Subject: {
                        Charset: 'UTF-8',
                        Data: subject,
                    },
                },
                Source: `${MAIL_FROM_USERNAME}@${HOST_NAME}` /* required */,
                ReplyToAddresses: [`${MAIL_FROM_USERNAME}@${HOST_NAME}`],
            }

            log.debug('Attempting to send message ', params)
            try {
                // Create the promise and SES service object
                var sendPromise = new AWS.SES({
                    apiVersion: '2010-12-01',
                }).sendEmail(params, (err, response) => {
                    if (err) {
                        throw err
                    } else {
                        resolve(response)
                    }
                })
            } catch (e) {
                reject(e)
            }
        })
    } else {
        /* Sending email in on-prem environment */
        return new Promise((resolve, reject) => {
            const from = `${MAIL_FROM_NAME} <${MAIL_FROM_USERNAME}@${HOST_NAME}>`
            const message = {
                from,
                subject,
                text,
                html,
                to: filteredTo.join(', '),
                cc: filteredCc.join(', '),
            }

            log.debug('Attempting to send message ', message)

            try {
                transporter.sendMail(message, (err, response) => {
                    if (err) {
                        throw err
                    } else {
                        resolve(response)
                    }
                })
            } catch (e) {
                reject(e)
            }
        })
    }
}
