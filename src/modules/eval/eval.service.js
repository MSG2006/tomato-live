const { randomUUID } = require("crypto");
const { pool } = require("../../config/database");
const { generateToken } = require("../../utils/jwt");

function createUsers(count, role) {
    return Array.from({ length: count }, (_, index) => ({
        id: randomUUID(),
        name: `${role}_${index + 1}`,
        role
    }));
}

async function createActors(data) {
    const client = await pool.connect();

    const {
        riders,
        restaurants,
        customers,
        near,
        rider_capacity
    } = data;

    try {
        await client.query("BEGIN");

        const riderUsers = createUsers(riders, "rider");

        const restaurantUsers = createUsers(
            restaurants,
            "restaurant"
        );

        const customerUsers = createUsers(
            customers,
            "customer"
        );

        const allUsers = [
            ...riderUsers,
            ...restaurantUsers,
            ...customerUsers
        ];

        // Insert all users in one query
        await client.query(
            `INSERT INTO users (id, name, role)
             SELECT *
             FROM UNNEST(
                $1::uuid[],
                $2::text[],
                $3::text[]
             )`,
            [
                allUsers.map(user => user.id),
                allUsers.map(user => user.name),
                allUsers.map(user => user.role)
            ]
        );

        if (riderUsers.length > 0) {
            const riderIds = riderUsers.map(user => user.id);

            // Create rider profiles
            await client.query(
                `INSERT INTO riders (id, capacity)
                 SELECT id, $2
                 FROM UNNEST($1::uuid[]) AS t(id)`,
                [riderIds, rider_capacity]
            );

            // Place riders within 500 metres
            await client.query(
                `INSERT INTO rider_locations
                    (rider_id, location)
                 SELECT
                    id,
                    ST_Project(
                        ST_SetSRID(
                            ST_MakePoint($2, $3),
                            4326
                        )::geography,
                        random() * 500,
                        random() * 2 * pi()
                    )
                 FROM UNNEST($1::uuid[]) AS t(id)`,
                [riderIds, near.lng, near.lat]
            );
        }

        if (restaurantUsers.length > 0) {
            await client.query(
                `INSERT INTO restaurants
                    (id, name, location)
                 SELECT
                    id,
                    name,
                    ST_Project(
                        ST_SetSRID(
                            ST_MakePoint($3, $4),
                            4326
                        )::geography,
                        random() * 200,
                        random() * 2 * pi()
                    )
                 FROM UNNEST(
                    $1::uuid[],
                    $2::text[]
                 ) AS t(id, name)`,
                [
                    restaurantUsers.map(user => user.id),
                    restaurantUsers.map(user => user.name),
                    near.lng,
                    near.lat
                ]
            );
        }

        const result = {
            riders: riderUsers.map(user => ({
                id: user.id,
                token: generateToken(user),
                capacity: rider_capacity
            })),

            restaurants: restaurantUsers.map(user => ({
                id: user.id,
                token: generateToken(user)
            })),

            customers: customerUsers.map(user => ({
                id: user.id,
                token: generateToken(user)
            }))
        };

        await client.query("COMMIT");

        return result;

    } catch (error) {
        await client.query("ROLLBACK");
        throw error;
    } finally {
        client.release();
    }
}

module.exports = {
    createActors
};