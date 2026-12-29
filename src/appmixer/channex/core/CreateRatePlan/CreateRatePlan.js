'use strict';

const lib = require('../../lib');

module.exports = {

    async receive(context) {

        const {
            propertyId, roomTypeId, title, currency, sellMode, mealType, occupancy, rate
        } = context.messages.in.content;
        if (!propertyId) {
            throw new context.CancelError('Property is required!');
        }
        if (!roomTypeId) {
            throw new context.CancelError('Room Type is required!');
        }
        if (!title) {
            throw new context.CancelError('Title is required!');
        }
        if (!occupancy) {
            throw new context.CancelError('Occupancy is required!');
        }
        const option = { occupancy: Number(occupancy), is_primary: true };
        if (rate !== undefined && rate !== null && rate !== '') {
            option.rate = String(rate);
        }
        const ratePlan = { property_id: propertyId, room_type_id: roomTypeId, title, options: [option] };
        if (currency) {
            ratePlan.currency = currency;
        }
        if (sellMode) {
            ratePlan.sell_mode = sellMode;
        }
        if (mealType) {
            ratePlan.meal_type = mealType;
        }
        const { data } = await lib.apiRequest(context, { method: 'POST', path: '/rate_plans', data: { rate_plan: ratePlan } });
        return context.sendJson(lib.flatten(data.data), 'out');
    }
};
