import Foundation

public enum Pricing {
    public static func applyDiscount(total: Decimal, percent: Int) throws -> Decimal {
        guard (0...100).contains(percent) else { throw PricingError.invalidPercent }
        var value = total * Decimal(100 - percent) / 100
        var result = Decimal()
        NSDecimalRound(&result, &value, 2, .plain)
        return result
    }

    public static func basketTotal(basket: Basket) throws -> Decimal {
        let sum = basket.items.reduce(Decimal(0)) { $0 + $1.price * Decimal($1.quantity) }
        guard let percent = basket.discountPercent else { return sum }
        return try applyDiscount(total: sum, percent: percent)
    }
}
