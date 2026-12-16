'use strict';

const lib = require('../../lib');

const MODES = ['code', 'card', 'mobile_key', 'cloud_key'];
const DEFAULT_WAIT_MINUTES = 30;

function pickAccessMethod(method) {

    return {
        access_method_id: method.access_method_id,
        mode: method.mode,
        display_name: method.display_name,
        code: method.code || undefined,
        instant_key_url: method.instant_key_url || undefined,
        // A mobile key's token for the guest's app (Seam mobile SDK).
        client_session_token: method.client_session_token || undefined,
        is_issued: !!method.is_issued,
        issued_at: method.issued_at || undefined
    };
}

// What "issued" and "pending" carry: the grant, its credentials and the caller's Correlation ID.
function issuance(grant, methods, correlationId) {

    const accessMethods = methods.map(pickAccessMethod);
    const withCode = accessMethods.find(method => method.code);
    const withKey = accessMethods.find(method => method.instant_key_url);
    return {
        correlationId,
        access_grant_id: grant.access_grant_id,
        access_grant_key: grant.access_grant_key,
        reservation_key: grant.reservation_key,
        code: withCode ? withCode.code : undefined,
        instant_key_url: withKey ? withKey.instant_key_url : grant.instant_key_url,
        access_methods: accessMethods
    };
}

function problems(grant, methods) {

    const messages = (grant.errors || []).map(error => error.message || error.error_code);
    for (const method of methods) {
        for (const error of method.errors || []) {
            messages.push(method.mode + ': ' + (error.message || error.error_code));
        }
    }
    return messages;
}

function isIssued(grant, methods) {

    const requested = (grant.requested_access_methods || []).length || 1;
    return methods.length >= requested && methods.every(method => method.is_issued);
}

async function checkIssuance(context, { accessGrantId, correlationId, deadline }) {

    const [grantBody, methodsBody] = await Promise.all([
        lib.request(context, '/access_grants/get', { access_grant_id: accessGrantId }),
        lib.request(context, '/access_methods/list', { access_grant_id: accessGrantId, limit: 500 })
    ]);
    const grant = grantBody.access_grant;
    const methods = methodsBody.access_methods || [];

    const messages = problems(grant, methods);
    if (messages.length) {
        throw new context.CancelError(
            'Seam could not issue the access methods of access grant ' + accessGrantId + ': ' + messages.join('; ')
        );
    }
    if (isIssued(grant, methods)) {
        return context.sendJson(issuance(grant, methods, correlationId), 'issued');
    }
    if (Date.now() >= deadline) {
        // Seam programs credentials of a future stay close to its start: not an error.
        return context.sendJson(issuance(grant, methods, correlationId), 'pending');
    }
    return context.setTimeout({ accessGrantId, correlationId, deadline }, lib.CONTINUATION_INTERVAL_MS);
}

function toList(value, context, label) {

    return value ? lib.normalizeMultiselectInput(value, context, label) : [];
}

module.exports = {

    async receive(context) {

        if (context.messages.timeout) {
            return checkIssuance(context, context.messages.timeout.content);
        }

        const {
            userIdentityId,
            guestFullName,
            guestEmail,
            guestPhone,
            guestKey,
            deviceIds,
            entranceIds,
            spaceIds,
            startsAt,
            endsAt,
            accessModes,
            pinCode,
            reservationKey,
            accessGrantKey,
            name,
            waitMinutes,
            correlationId
        } = context.messages.in.content;

        if (!accessModes) {
            throw new context.CancelError('Access Methods is required!');
        }
        const modes = toList(accessModes, context, 'Access Methods');
        if (!modes.length) {
            throw new context.CancelError('Access Methods is required!');
        }
        const unknown = modes.filter(mode => !MODES.includes(mode));
        if (unknown.length) {
            throw new context.CancelError('Unsupported access method: ' + unknown.join(', ') + '. Use ' + MODES.join(', ') + '.');
        }

        const doors = lib.compact({
            device_ids: toList(deviceIds, context, 'Devices'),
            acs_entrance_ids: toList(entranceIds, context, 'Entrances'),
            space_ids: toList(spaceIds, context, 'Spaces')
        });
        if (!Object.keys(doors).length) {
            throw new context.CancelError('Set at least one of Devices, Entrances or Spaces.');
        }

        let guest;
        if (userIdentityId) {
            guest = { user_identity_id: userIdentityId };
        } else {
            const identity = lib.compact({
                full_name: guestFullName,
                email_address: guestEmail,
                phone_number: guestPhone,
                user_identity_key: guestKey
            });
            if (!Object.keys(identity).length) {
                throw new context.CancelError('Set User Identity, or the name, email, phone or key of a new guest.');
            }
            guest = { user_identity: identity };
        }

        const minutes = waitMinutes === undefined || waitMinutes === null || waitMinutes === ''
            ? DEFAULT_WAIT_MINUTES
            : Number(waitMinutes);
        if (!Number.isFinite(minutes) || minutes < 0) {
            throw new context.CancelError('Wait Up To (Minutes) must be 0 or a positive number.');
        }

        const body = await lib.request(context, '/access_grants/create', lib.compact({
            ...guest,
            ...doors,
            starts_at: startsAt,
            ends_at: endsAt,
            requested_access_methods: modes.map(mode => lib.compact({
                mode,
                code: mode === 'code' ? pinCode : undefined
            })),
            reservation_key: reservationKey,
            access_grant_key: accessGrantKey,
            name
        }));
        const grant = body.access_grant;

        await context.sendJson({ ...grant, correlationId }, 'out');

        const pending = {
            accessGrantId: grant.access_grant_id,
            correlationId,
            deadline: Date.now() + minutes * 60 * 1000
        };
        try {
            return await checkIssuance(context, pending);
        } catch (error) {
            if (error instanceof context.CancelError) {
                throw error;
            }
            // The grant exists and "out" was sent: a retry of this message would create it again.
            // A failed first check is repeated by the continuation instead.
            await context.log({ step: 'issuance-check-failed', accessGrantId: grant.access_grant_id, error: error.message });
            return context.setTimeout(pending, lib.CONTINUATION_INTERVAL_MS);
        }
    }
};
