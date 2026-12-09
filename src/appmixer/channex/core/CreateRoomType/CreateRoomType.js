'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const {
            propertyId, title, countOfRooms, occAdults, occChildren, occInfants, defaultOccupancy, roomKind
        } = context.messages.in.content;
        if (!propertyId) {
            throw new context.CancelError('Property is required!');
        }
        if (!title) {
            throw new context.CancelError('Title is required!');
        }
        if (countOfRooms === undefined || countOfRooms === null || countOfRooms === '') {
            throw new context.CancelError('Count Of Rooms is required!');
        }
        if (occAdults === undefined || occAdults === null || occAdults === '') {
            throw new context.CancelError('Max Adults is required!');
        }
        const roomType = {
            property_id: propertyId,
            title,
            count_of_rooms: Number(countOfRooms),
            occ_adults: Number(occAdults),
            occ_children: Number(occChildren || 0),
            occ_infants: Number(occInfants || 0)
        };
        if (defaultOccupancy) {
            roomType.default_occupancy = Number(defaultOccupancy);
        }
        if (roomKind) {
            roomType.room_kind = roomKind;
        }
        const { data } = await lib.apiRequest(context, { method: 'POST', path: '/room_types', data: { room_type: roomType } });
        return context.sendJson(lib.flatten(data.data), 'out');
    }
};
