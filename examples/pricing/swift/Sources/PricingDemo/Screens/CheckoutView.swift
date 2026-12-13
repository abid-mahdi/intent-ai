import SwiftUI

public struct CheckoutView: View {
    private let checkout: CheckoutState

    public init(checkout: CheckoutState) {
        self.checkout = checkout
    }

    public var body: some View {
        VStack(spacing: 16) {
            if checkout.basket.items.isEmpty {
                Text("Your basket is empty")
                    .accessibilityIdentifier("emptyMessage")
            } else {
                List(Array(checkout.basket.items.enumerated()), id: \.offset) { _, item in
                    HStack {
                        Text("\(item.quantity) × \(item.name)")
                        Spacer()
                        Text(money(item.price * Decimal(item.quantity)))
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("itemList")

                Text(money(checkout.total))
                    .font(.largeTitle.bold())
                    .accessibilityIdentifier("totalLabel")

                if checkout.isPaying {
                    ProgressView()
                        .accessibilityIdentifier("spinner")
                }

                Button("Pay") { checkout.pay() }
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.roundedRectangle(radius: 16))
                    .controlSize(.large)
                    .disabled(checkout.isPaying)
                    .accessibilityIdentifier("payButton")
            }
        }
        .padding()
        .fontDesign(.rounded)
        .tint(.orange)
    }

    private func money(_ amount: Decimal) -> String {
        amount.formatted(.currency(code: Locale.current.currency?.identifier ?? "USD"))
    }
}
